package httpserver

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type brokerMandateResponse struct {
	ID                    string              `json:"id"`
	LeaseID               string              `json:"lease_id"`
	TenantName            string              `json:"tenant_name"`
	BrokerName            string              `json:"broker_name"`
	BrokerEmail           string              `json:"broker_email"`
	BrokeragePercent      float64             `json:"brokerage_percent"`
	AdministrationPercent float64             `json:"administration_percent"`
	ContractSigned        bool                `json:"contract_signed"`
	Notes                 string              `json:"notes"`
	Fees                  []brokerFeeResponse `json:"fees"`
}

type brokerFeeResponse struct {
	FeeType       string `json:"fee_type"`
	Period        string `json:"period"`
	ReceivedMinor int64  `json:"received_minor"`
	AmountMinor   int64  `json:"amount_minor"`
	PaidMinor     int64  `json:"paid_minor"`
	PendingMinor  int64  `json:"pending_minor"`
}

type querier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

// loadBrokerFees derives what the owner owes from the rent confirmed as received, so a fee
// never exists for rent that was not paid. Brokerage is owed once, when the first rent of
// the lease is paid in full. Changing the percentages recalculates what is still pending.
func loadBrokerFees(ctx context.Context, db querier, mandateID string) ([]brokerFeeResponse, error) {
	rows, err := db.Query(ctx, `
		WITH mandate AS (SELECT * FROM broker_mandates WHERE id = $1),
		rent AS (
			SELECT charge.period, charge.original_amount_minor, charge.status,
			       COALESCE((SELECT sum(allocation.amount_minor) FROM payment_allocations allocation
			                 WHERE allocation.charge_id = charge.id AND allocation.status = 'confirmed'), 0) AS received,
			       row_number() OVER (ORDER BY charge.period) AS position
			FROM charges charge JOIN mandate ON mandate.lease_id = charge.lease_id
			WHERE charge.charge_type = 'rent' AND charge.status <> 'cancelled'
		), fee AS (
			SELECT 'brokerage' AS fee_type, rent.period, rent.received,
			       round(rent.original_amount_minor * mandate.brokerage_percent / 100) AS amount
			FROM rent, mandate WHERE rent.position = 1 AND rent.status = 'paid'
			UNION ALL
			SELECT 'administration', rent.period, rent.received, round(rent.received * mandate.administration_percent / 100)
			FROM rent, mandate WHERE rent.received > 0
		), paid AS (
			SELECT fee_type, period, sum(amount_minor) AS amount FROM broker_fee_payments WHERE mandate_id = $1 GROUP BY fee_type, period
		)
		SELECT fee_type, period, COALESCE(fee.received, 0)::bigint, COALESCE(fee.amount, 0)::bigint, COALESCE(paid.amount, 0)::bigint,
		       GREATEST(COALESCE(fee.amount, 0) - COALESCE(paid.amount, 0), 0)::bigint
		FROM fee FULL JOIN paid USING (fee_type, period)
		WHERE COALESCE(fee.amount, 0) > 0 OR paid.amount > 0
		ORDER BY period, fee_type DESC
	`, mandateID)
	if err != nil {
		return nil, err
	}
	fees, err := pgx.CollectRows(rows, pgx.RowToStructByPos[brokerFeeResponse])
	if fees == nil {
		fees = []brokerFeeResponse{}
	}
	return fees, err
}

func (app *application) listBrokerMandates(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	rows, err := app.db.Query(r.Context(), `
		SELECT mandate.id, mandate.lease_id, tenant.name, mandate.broker_name, COALESCE(mandate.broker_email, ''),
		       mandate.brokerage_percent::float8, mandate.administration_percent::float8, mandate.contract_signed, COALESCE(mandate.notes, '')
		FROM broker_mandates mandate JOIN leases lease ON lease.id = mandate.lease_id JOIN tenants tenant ON tenant.id = lease.tenant_id
		WHERE mandate.organization_id = $1 AND mandate.property_id = $2
		ORDER BY (lease.status IN ('active', 'ending')) DESC, lease.starts_on DESC
	`, person.OrganizationID, chi.URLParam(r, "propertyID"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "broker_read_failed", "No fue posible consultar a la corredora.")
		return
	}
	mandates, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (brokerMandateResponse, error) {
		var item brokerMandateResponse
		return item, row.Scan(&item.ID, &item.LeaseID, &item.TenantName, &item.BrokerName, &item.BrokerEmail,
			&item.BrokeragePercent, &item.AdministrationPercent, &item.ContractSigned, &item.Notes)
	})
	for index := range mandates {
		if err == nil {
			mandates[index].Fees, err = loadBrokerFees(r.Context(), app.db, mandates[index].ID)
		}
	}
	if err != nil {
		app.logger.Error("read broker mandates", "error", err)
		writeError(w, http.StatusInternalServerError, "broker_read_failed", "No fue posible consultar a la corredora.")
		return
	}
	if mandates == nil {
		mandates = []brokerMandateResponse{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"mandates": mandates})
}

// saveBrokerMandate creates or replaces the broker's terms for the current lease.
func (app *application) saveBrokerMandate(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if !requireRentalManager(w, person) {
		return
	}
	var input struct {
		BrokerName            string   `json:"broker_name"`
		BrokerEmail           string   `json:"broker_email"`
		BrokeragePercent      *float64 `json:"brokerage_percent"`
		AdministrationPercent *float64 `json:"administration_percent"`
		ContractSigned        bool     `json:"contract_signed"`
		Notes                 string   `json:"notes"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	input.BrokerName, input.BrokerEmail, input.Notes = strings.TrimSpace(input.BrokerName), strings.TrimSpace(input.BrokerEmail), strings.TrimSpace(input.Notes)
	validPercent := func(value *float64) bool { return value != nil && *value >= 0 && *value <= 100 }
	if len(input.BrokerName) < 2 || len(input.BrokerName) > 200 || len(input.Notes) > 2000 || (input.BrokerEmail != "" && !validEmail(input.BrokerEmail)) ||
		!validPercent(input.BrokeragePercent) || !validPercent(input.AdministrationPercent) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_broker_mandate", "Revisa el nombre, correo y porcentajes de la corredora.")
		return
	}
	var mandateID string
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO broker_mandates (organization_id, property_id, lease_id, broker_name, broker_email, brokerage_percent, administration_percent, contract_signed, notes, created_by, updated_by)
			SELECT organization_id, property_id, id, $3, NULLIF($4, ''), $5::float8::numeric, $6::float8::numeric, $7, NULLIF($8, ''), $9, $9
			FROM leases WHERE organization_id = $1 AND property_id = $2 AND status IN ('active', 'ending')
			ON CONFLICT (lease_id) DO UPDATE SET broker_name = EXCLUDED.broker_name, broker_email = EXCLUDED.broker_email,
				brokerage_percent = EXCLUDED.brokerage_percent, administration_percent = EXCLUDED.administration_percent,
				contract_signed = EXCLUDED.contract_signed, notes = EXCLUDED.notes, updated_by = EXCLUDED.updated_by, updated_at = now()
			RETURNING id
		`, person.OrganizationID, chi.URLParam(r, "propertyID"), input.BrokerName, input.BrokerEmail, *input.BrokeragePercent,
			*input.AdministrationPercent, input.ContractSigned, input.Notes, person.UserID).Scan(&mandateID); err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "broker_mandate.saved", "broker_mandate", mandateID, nil, input)
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusConflict, "active_lease_required", "Primero registra el contrato de arriendo vigente.")
		return
	}
	if err != nil {
		app.logger.Error("save broker mandate", "error", err)
		writeError(w, http.StatusInternalServerError, "broker_save_failed", "No fue posible guardar a la corredora.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"mandate_id": mandateID})
}

var errBrokerFeeExceeded = errors.New("payment exceeds pending broker fee")

func (app *application) payBrokerFee(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if !requireRentalManager(w, person) {
		return
	}
	var input struct {
		FeeType     string `json:"fee_type"`
		Period      string `json:"period"`
		AmountMinor int64  `json:"amount_minor"`
		PaidOn      string `json:"paid_on"`
		Reference   string `json:"reference"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	input.Reference = strings.TrimSpace(input.Reference)
	_, dateErr := time.Parse("2006-01-02", input.PaidOn)
	if (input.FeeType != "brokerage" && input.FeeType != "administration") || input.AmountMinor <= 0 || dateErr != nil || len(input.Reference) > 200 {
		writeError(w, http.StatusUnprocessableEntity, "invalid_broker_payment", "Revisa el tipo de honorario, período, monto y fecha.")
		return
	}
	mandateID := chi.URLParam(r, "mandateID")
	var paymentID string
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		// The lock keeps two simultaneous payments from both fitting in the same pending amount.
		if err := tx.QueryRow(r.Context(), `SELECT id FROM broker_mandates WHERE id = $1 AND organization_id = $2 FOR UPDATE`, mandateID, person.OrganizationID).Scan(&mandateID); err != nil {
			return err
		}
		fees, err := loadBrokerFees(r.Context(), tx, mandateID)
		if err != nil {
			return err
		}
		var pending int64
		for _, fee := range fees {
			if fee.FeeType == input.FeeType && fee.Period == input.Period {
				pending = fee.PendingMinor
			}
		}
		if input.AmountMinor > pending {
			return errBrokerFeeExceeded
		}
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO broker_fee_payments (organization_id, mandate_id, fee_type, period, amount_minor, paid_on, reference, created_by)
			VALUES ($1, $2, $3, $4, $5, $6, NULLIF($7, ''), $8) RETURNING id
		`, person.OrganizationID, mandateID, input.FeeType, input.Period, input.AmountMinor, input.PaidOn, input.Reference, person.UserID).Scan(&paymentID); err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "broker_fee.paid", "broker_fee_payment", paymentID, nil, input)
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, http.StatusNotFound, "broker_mandate_not_found", "La corredora no está registrada.")
	case errors.Is(err, errBrokerFeeExceeded):
		writeError(w, http.StatusConflict, "broker_fee_exceeded", "El monto supera lo que se debe por ese honorario. Sólo se debe por rentas ya conciliadas.")
	case err != nil:
		app.logger.Error("pay broker fee", "error", err)
		writeError(w, http.StatusInternalServerError, "broker_payment_failed", "No fue posible registrar el pago a la corredora.")
	default:
		writeJSON(w, http.StatusCreated, map[string]any{"payment_id": paymentID})
	}
}

func requireRentalManager(w http.ResponseWriter, person principal) bool {
	if person.Role != "organization_admin" && person.Role != "property_manager" {
		writeError(w, http.StatusForbidden, "rental_manager_required", "No tienes permisos para administrar arriendos.")
		return false
	}
	return true
}
