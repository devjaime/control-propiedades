package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type leaseHistoryResponse struct {
	ID                 string `json:"id"`
	TenantName         string `json:"tenant_name"`
	TenantEmail        string `json:"tenant_email"`
	StartsOn           string `json:"starts_on"`
	EndsOn             string `json:"ends_on"`
	EndedOn            string `json:"ended_on"`
	EndReason          string `json:"end_reason"`
	Status             string `json:"status"`
	RentAmountMinor    int64  `json:"rent_amount_minor"`
	CurrencyCode       string `json:"currency_code"`
	PaymentDay         int16  `json:"payment_day"`
	OverdueMinor       int64  `json:"overdue_minor"`
	PendingPayments    int64  `json:"pending_payments"`
	TenantPortalActive bool   `json:"tenant_portal_active"`
	Version            int64  `json:"version"`
}

// listLeases returns every tenancy of a property, current one first, with what is
// still owed on each so an old tenancy can be settled after it is closed.
func (app *application) listLeases(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	rows, err := app.db.Query(r.Context(), `
		SELECT lease.id, tenant.name, COALESCE(tenant.email, ''), to_char(lease.starts_on, 'YYYY-MM-DD'),
		       COALESCE(to_char(lease.ends_on, 'YYYY-MM-DD'), ''), COALESCE(to_char(lease.ended_on, 'YYYY-MM-DD'), ''),
		       COALESCE(lease.end_reason, ''), lease.status, lease.rent_amount_minor, lease.currency_code, lease.payment_day,
		       COALESCE((SELECT sum(balance_minor) FROM charges
		                 WHERE lease_id = lease.id AND status NOT IN ('paid', 'cancelled') AND due_date < current_date), 0)::bigint,
		       (SELECT count(*) FROM payments WHERE lease_id = lease.id AND status = 'pending_reconciliation'),
		       EXISTS (SELECT 1 FROM tenant_portal_links WHERE lease_id = lease.id AND status = 'active'),
		       lease.version
		FROM leases lease JOIN tenants tenant ON tenant.id = lease.tenant_id
		WHERE lease.organization_id = $1 AND lease.property_id = $2
		ORDER BY (lease.status IN ('active', 'ending')) DESC, lease.starts_on DESC
	`, person.OrganizationID, chi.URLParam(r, "propertyID"))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "leases_read_failed", "No fue posible consultar los contratos.")
		return
	}
	defer rows.Close()
	leases := make([]leaseHistoryResponse, 0)
	for rows.Next() {
		var item leaseHistoryResponse
		if err := rows.Scan(&item.ID, &item.TenantName, &item.TenantEmail, &item.StartsOn, &item.EndsOn, &item.EndedOn,
			&item.EndReason, &item.Status, &item.RentAmountMinor, &item.CurrencyCode, &item.PaymentDay,
			&item.OverdueMinor, &item.PendingPayments, &item.TenantPortalActive, &item.Version); err != nil {
			writeError(w, http.StatusInternalServerError, "leases_read_failed", "No fue posible consultar los contratos.")
			return
		}
		leases = append(leases, item)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "leases_read_failed", "No fue posible consultar los contratos.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"leases": leases})
}

// agentSession lets a client check its credential and what it allows.
func (app *application) agentSession(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	writeJSON(w, http.StatusOK, map[string]any{"organization": person.Organization, "user": person.Name, "role": person.Role, "scopes": person.Scopes})
}

func (app *application) agentRead(next http.HandlerFunc, scopes ...string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		for _, scope := range scopes {
			if !requireScope(w, currentPrincipal(r), scope) {
				return
			}
		}
		next(w, r)
	}
}

// agentConfirmedWrite exposes a portal handler to agents. It requires confirm=true in
// the body and removes it, because the portal handlers reject unknown fields.
func (app *application) agentConfirmedWrite(scope string, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		person := currentPrincipal(r)
		if !requireScope(w, person, scope) {
			return
		}
		if person.Role != "organization_admin" && person.Role != "property_manager" {
			writeError(w, http.StatusForbidden, "agent_role_forbidden", "El usuario de esta credencial no puede administrar arriendos.")
			return
		}
		var body map[string]json.RawMessage
		if err := decodeJSON(w, r, &body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
			return
		}
		if string(body["confirm"]) != "true" {
			writeError(w, http.StatusUnprocessableEntity, "explicit_confirmation_required", "La escritura requiere confirm=true.")
			return
		}
		delete(body, "confirm")
		payload, err := json.Marshal(body)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "La solicitud contiene datos inválidos.")
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(payload))
		r.ContentLength = int64(len(payload))
		next(w, r)
	}
}

// revokeTenantPortalLinks closes every open portal link of a property. The link belongs
// to a tenancy, so it must not survive a change of tenant.
func revokeTenantPortalLinks(ctx context.Context, tx pgx.Tx, person principal, propertyID, reason string) error {
	rows, err := tx.Query(ctx, `
		UPDATE tenant_portal_links SET status = 'revoked', revoked_at = now()
		WHERE organization_id = $1 AND property_id = $2 AND status = 'active'
		RETURNING id
	`, person.OrganizationID, propertyID)
	if err != nil {
		return err
	}
	linkIDs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return err
	}
	for _, linkID := range linkIDs {
		if err := audit(ctx, tx, person, "tenant_portal.revoked", "tenant_portal_link", linkID,
			map[string]any{"status": "active"}, map[string]any{"status": "revoked", "reason": reason}); err != nil {
			return err
		}
	}
	return nil
}

// cancelChargesAfterLeaseEnd cancels the rent that the calendar generated in advance for
// months after the end of the lease. The closing month stays owed: prorating it is a
// human decision. Charges with a payment are never touched.
func cancelChargesAfterLeaseEnd(ctx context.Context, tx pgx.Tx, person principal, leaseID, endPeriod string) (int64, error) {
	rows, err := tx.Query(ctx, `
		UPDATE charges SET status = 'cancelled', updated_at = now(), version = version + 1
		WHERE organization_id = $1 AND lease_id = $2 AND charge_type = 'rent' AND origin = 'automatic'
		  AND period > $3 AND status IN ('pending', 'overdue')
		  AND NOT EXISTS (
			SELECT 1 FROM payment_allocations allocation JOIN payments payment ON payment.id = allocation.payment_id
			WHERE allocation.charge_id = charges.id AND payment.status NOT IN ('rejected', 'reversed', 'duplicate')
		  )
		RETURNING id
	`, person.OrganizationID, leaseID, endPeriod)
	if err != nil {
		return 0, err
	}
	chargeIDs, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil || len(chargeIDs) == 0 {
		return 0, err
	}
	_, err = tx.Exec(ctx, `
		UPDATE notifications SET status = 'dismissed'
		WHERE organization_id = $1 AND entity_type = 'charge' AND entity_id = ANY($2::uuid[]) AND status IN ('unread', 'read')
	`, person.OrganizationID, chargeIDs)
	return int64(len(chargeIDs)), err
}
