package httpserver

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	appauth "github.com/devjaime/control-propiedades/apps/api/internal/auth"
)

var legalCaseSchemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS legal_case_links (
		id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
		organization_id uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
		property_id uuid NOT NULL REFERENCES properties(id) ON DELETE CASCADE,
		lawyer_name text NOT NULL CHECK (length(trim(lawyer_name)) BETWEEN 2 AND 160),
		lawyer_email text CHECK (lawyer_email IS NULL OR length(trim(lawyer_email)) BETWEEN 3 AND 320),
		token_prefix varchar(16) NOT NULL,
		token_hash bytea NOT NULL UNIQUE,
		status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
		expires_at timestamptz NOT NULL,
		last_accessed_at timestamptz,
		access_count integer NOT NULL DEFAULT 0 CHECK (access_count >= 0),
		created_by uuid NOT NULL REFERENCES users(id),
		created_at timestamptz NOT NULL DEFAULT now(),
		revoked_at timestamptz,
		CHECK (expires_at > created_at),
		CHECK ((status = 'revoked') = (revoked_at IS NOT NULL))
	)`,
	`CREATE INDEX IF NOT EXISTS legal_case_links_property_idx ON legal_case_links (organization_id, property_id, created_at DESC)`,
	`CREATE INDEX IF NOT EXISTS legal_case_links_active_token_idx ON legal_case_links (token_hash, expires_at) WHERE status = 'active'`,
	`CREATE TABLE IF NOT EXISTS legal_case_access_events (
		id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
		legal_case_link_id uuid NOT NULL REFERENCES legal_case_links(id) ON DELETE RESTRICT,
		event_type text NOT NULL CHECK (event_type IN ('case_viewed', 'document_downloaded')),
		document_id uuid REFERENCES documents(id) ON DELETE RESTRICT,
		occurred_at timestamptz NOT NULL DEFAULT now(),
		CHECK ((event_type = 'document_downloaded') = (document_id IS NOT NULL))
	)`,
	`CREATE INDEX IF NOT EXISTS legal_case_access_events_link_time_idx ON legal_case_access_events (legal_case_link_id, occurred_at DESC)`,
}

func (app *application) ensureLegalCaseSchema(ctx context.Context) error {
	app.legalCaseSchemaOnce.Do(func() {
		for _, statement := range legalCaseSchemaStatements {
			if _, err := app.db.Exec(ctx, statement); err != nil {
				app.legalCaseSchemaErr = err
				return
			}
		}
	})
	return app.legalCaseSchemaErr
}

type legalCaseLinkResponse struct {
	ID             string                 `json:"id"`
	PropertyID     string                 `json:"property_id"`
	LawyerName     string                 `json:"lawyer_name"`
	LawyerEmail    string                 `json:"lawyer_email"`
	TokenPrefix    string                 `json:"token_prefix"`
	Status         string                 `json:"status"`
	URL            string                 `json:"url,omitempty"`
	ExpiresAt      time.Time              `json:"expires_at"`
	LastAccessedAt *time.Time             `json:"last_accessed_at"`
	AccessCount    int                    `json:"access_count"`
	CreatedAt      time.Time              `json:"created_at"`
	AccessEvents   []legalCaseAccessEvent `json:"access_events"`
}

type legalCaseAccessEvent struct {
	ID           string    `json:"id"`
	EventType    string    `json:"event_type"`
	DocumentID   string    `json:"document_id"`
	DocumentName string    `json:"document_name"`
	OccurredAt   time.Time `json:"occurred_at"`
}

type legalCaseAccess struct {
	LinkID, OrganizationID, PropertyID, LawyerName, LawyerEmail string
	ExpiresAt                                                   time.Time
}

type legalCaseLease struct {
	ID                 string                     `json:"id"`
	TenantName         string                     `json:"tenant_name"`
	StartsOn           string                     `json:"starts_on"`
	EndsOn             string                     `json:"ends_on"`
	Status             string                     `json:"status"`
	RentAmountMinor    int64                      `json:"rent_amount_minor"`
	CurrencyCode       string                     `json:"currency_code"`
	PaymentDay         int16                      `json:"payment_day"`
	ScheduleKind       string                     `json:"schedule_kind"`
	AgreementNotes     string                     `json:"agreement_notes"`
	SpecialTerms       string                     `json:"special_terms"`
	VacateNoticeMonths int16                      `json:"vacate_notice_months"`
	VacateNoticeDays   int16                      `json:"vacate_notice_days"`
	Installments       []leaseInstallmentResponse `json:"installments"`
}

type legalCaseDocument struct {
	ID              string    `json:"id"`
	DocumentType    string    `json:"document_type"`
	DisplayName     string    `json:"display_name"`
	OriginalName    string    `json:"original_name"`
	MimeType        string    `json:"mime_type"`
	SizeBytes       int64     `json:"size_bytes"`
	SHA256          string    `json:"sha256"`
	Tags            []string  `json:"tags"`
	Status          string    `json:"status"`
	DocumentDate    string    `json:"document_date"`
	Period          string    `json:"period"`
	Issuer          string    `json:"issuer"`
	AmountMinor     int64     `json:"amount_minor"`
	CurrencyCode    string    `json:"currency_code"`
	Confidentiality string    `json:"confidentiality"`
	CreatedAt       time.Time `json:"created_at"`
}

type legalCaseIncident struct {
	ID           string                         `json:"id"`
	Reference    string                         `json:"reference"`
	Title        string                         `json:"title"`
	Summary      string                         `json:"summary"`
	Status       string                         `json:"status"`
	Priority     string                         `json:"priority"`
	Habitability string                         `json:"habitability"`
	EventDate    string                         `json:"event_date"`
	Tasks        []tenantPortalTask             `json:"tasks"`
	Updates      []tenantPortalUpdate           `json:"updates"`
	Documents    []tenantPortalIncidentDocument `json:"documents"`
}

type legalCaseApplication struct {
	ID              string    `json:"id"`
	FullName        string    `json:"full_name"`
	Status          string    `json:"status"`
	CommercialCheck bool      `json:"commercial_report_provenance_confirmed"`
	Notes           string    `json:"notes"`
	CreatedAt       time.Time `json:"created_at"`
}

func (app *application) listLegalCaseLinks(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if err := app.ensureLegalCaseSchema(r.Context()); err != nil {
		app.writeLegalCaseSchemaError(w, err)
		return
	}
	propertyID := chi.URLParam(r, "propertyID")
	rows, err := app.db.Query(r.Context(), `
		SELECT link.id, link.property_id, link.lawyer_name, COALESCE(link.lawyer_email,''),
		       link.token_prefix, link.status, link.expires_at, link.last_accessed_at,
		       link.access_count, link.created_at
		FROM legal_case_links link
		JOIN properties property ON property.id = link.property_id
		WHERE link.organization_id = $1 AND link.property_id = $2
		  AND property.organization_id = $1
		ORDER BY link.created_at DESC
	`, person.OrganizationID, propertyID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "legal_case_links_read_failed", "No fue posible consultar los accesos legales.")
		return
	}
	defer rows.Close()
	links := make([]legalCaseLinkResponse, 0)
	for rows.Next() {
		var link legalCaseLinkResponse
		if err := rows.Scan(&link.ID, &link.PropertyID, &link.LawyerName, &link.LawyerEmail,
			&link.TokenPrefix, &link.Status, &link.ExpiresAt, &link.LastAccessedAt,
			&link.AccessCount, &link.CreatedAt); err != nil {
			writeError(w, http.StatusInternalServerError, "legal_case_links_read_failed", "No fue posible consultar los accesos legales.")
			return
		}
		link.AccessEvents, err = app.loadLegalCaseAccessEvents(r, link.ID)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "legal_case_links_read_failed", "No fue posible consultar el historial de accesos.")
			return
		}
		links = append(links, link)
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "legal_case_links_read_failed", "No fue posible consultar los accesos legales.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"links": links})
}

func (app *application) loadLegalCaseAccessEvents(r *http.Request, linkID string) ([]legalCaseAccessEvent, error) {
	rows, err := app.db.Query(r.Context(), `
		SELECT event.id, event.event_type, COALESCE(event.document_id::text,''),
		       COALESCE(document.display_name,''), event.occurred_at
		FROM legal_case_access_events event
		LEFT JOIN documents document ON document.id = event.document_id
		WHERE event.legal_case_link_id = $1
		ORDER BY event.occurred_at DESC LIMIT 20
	`, linkID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	events := make([]legalCaseAccessEvent, 0)
	for rows.Next() {
		var event legalCaseAccessEvent
		if err := rows.Scan(&event.ID, &event.EventType, &event.DocumentID, &event.DocumentName, &event.OccurredAt); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, rows.Err()
}

func (app *application) createLegalCaseLink(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if person.Role != "organization_admin" && person.Role != "property_manager" && person.Role != "owner" {
		writeError(w, http.StatusForbidden, "legal_case_link_forbidden", "No tienes permisos para compartir el expediente legal.")
		return
	}
	if err := app.ensureLegalCaseSchema(r.Context()); err != nil {
		app.writeLegalCaseSchemaError(w, err)
		return
	}
	propertyID := chi.URLParam(r, "propertyID")
	var input struct {
		LawyerName  string `json:"lawyer_name"`
		LawyerEmail string `json:"lawyer_email"`
		ExpiresDays int    `json:"expires_days"`
	}
	if err := decodeJSON(w, r, &input); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
		return
	}
	input.LawyerName = strings.TrimSpace(input.LawyerName)
	input.LawyerEmail = strings.ToLower(strings.TrimSpace(input.LawyerEmail))
	if input.ExpiresDays == 0 {
		input.ExpiresDays = 14
	}
	if len(input.LawyerName) < 2 || len(input.LawyerName) > 160 || input.ExpiresDays < 1 || input.ExpiresDays > 90 || (input.LawyerEmail != "" && !validEmail(input.LawyerEmail)) {
		writeError(w, http.StatusUnprocessableEntity, "invalid_legal_case_link", "Revisa el nombre, correo y vigencia (entre 1 y 90 días).")
		return
	}
	plain, _, err := appauth.NewSessionToken()
	if err != nil {
		writeError(w, http.StatusInternalServerError, "legal_case_token_failed", "No fue posible generar el acceso seguro.")
		return
	}
	token := "lc_" + plain
	tokenHash := appauth.HashSessionToken(token)
	expiresAt := time.Now().Add(time.Duration(input.ExpiresDays) * 24 * time.Hour)
	var link legalCaseLinkResponse
	err = pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		var exists bool
		if err := tx.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM properties WHERE id=$1 AND organization_id=$2 AND status <> 'archived')`, propertyID, person.OrganizationID).Scan(&exists); err != nil {
			return err
		}
		if !exists {
			return pgx.ErrNoRows
		}
		if err := tx.QueryRow(r.Context(), `
			INSERT INTO legal_case_links (
				organization_id, property_id, lawyer_name, lawyer_email, token_prefix,
				token_hash, expires_at, created_by
			) VALUES ($1,$2,$3,NULLIF($4,''),$5,$6,$7,$8)
			RETURNING id, property_id, lawyer_name, COALESCE(lawyer_email,''), token_prefix,
			          status, expires_at, last_accessed_at, access_count, created_at
		`, person.OrganizationID, propertyID, input.LawyerName, input.LawyerEmail,
			token[:12], tokenHash, expiresAt, person.UserID).Scan(
			&link.ID, &link.PropertyID, &link.LawyerName, &link.LawyerEmail, &link.TokenPrefix,
			&link.Status, &link.ExpiresAt, &link.LastAccessedAt, &link.AccessCount, &link.CreatedAt,
		); err != nil {
			return err
		}
		return audit(r.Context(), tx, person, "legal_case_link.created", "legal_case_link", link.ID, nil,
			map[string]any{"property_id": propertyID, "lawyer_name": input.LawyerName, "expires_at": expiresAt, "token_prefix": link.TokenPrefix})
	})
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "property_not_found", "La propiedad no existe.")
		return
	}
	if err != nil {
		app.logger.Error("create legal case link", "error", err)
		writeError(w, http.StatusInternalServerError, "legal_case_link_create_failed", "No fue posible crear el acceso legal.")
		return
	}
	link.URL = strings.TrimSuffix(app.options.PublicWebURL, "/") + "/caso-legal/" + token
	link.AccessEvents = make([]legalCaseAccessEvent, 0)
	writeJSON(w, http.StatusCreated, map[string]any{"link": link})
}

func (app *application) revokeLegalCaseLink(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if person.Role != "organization_admin" && person.Role != "property_manager" && person.Role != "owner" {
		writeError(w, http.StatusForbidden, "legal_case_link_forbidden", "No tienes permisos para revocar este acceso.")
		return
	}
	if err := app.ensureLegalCaseSchema(r.Context()); err != nil {
		app.writeLegalCaseSchemaError(w, err)
		return
	}
	propertyID, linkID := chi.URLParam(r, "propertyID"), chi.URLParam(r, "linkID")
	var revoked bool
	err := pgx.BeginFunc(r.Context(), app.db, func(tx pgx.Tx) error {
		command, err := tx.Exec(r.Context(), `
			UPDATE legal_case_links SET status='revoked', revoked_at=now()
			WHERE id=$1 AND property_id=$2 AND organization_id=$3 AND status='active'
		`, linkID, propertyID, person.OrganizationID)
		if err != nil {
			return err
		}
		revoked = command.RowsAffected() > 0
		if !revoked {
			return nil
		}
		return audit(r.Context(), tx, person, "legal_case_link.revoked", "legal_case_link", linkID,
			map[string]any{"status": "active"}, map[string]any{"status": "revoked"})
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "legal_case_link_revoke_failed", "No fue posible revocar el acceso.")
		return
	}
	if !revoked {
		writeError(w, http.StatusNotFound, "legal_case_link_not_found", "El acceso no existe o ya estaba revocado.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"status": "revoked"})
}

func (app *application) authenticateLegalCase(r *http.Request) (legalCaseAccess, error) {
	token := strings.TrimSpace(chi.URLParam(r, "token"))
	if !validLegalCaseToken(token) {
		return legalCaseAccess{}, pgx.ErrNoRows
	}
	if err := app.ensureLegalCaseSchema(r.Context()); err != nil {
		return legalCaseAccess{}, err
	}
	var access legalCaseAccess
	err := app.db.QueryRow(r.Context(), `
		SELECT id, organization_id, property_id, lawyer_name, COALESCE(lawyer_email,''), expires_at
		FROM legal_case_links
		WHERE token_hash=$1 AND status='active' AND expires_at > now()
	`, appauth.HashSessionToken(token)).Scan(&access.LinkID, &access.OrganizationID, &access.PropertyID,
		&access.LawyerName, &access.LawyerEmail, &access.ExpiresAt)
	return access, err
}

func (app *application) writeLegalCaseSchemaError(w http.ResponseWriter, err error) {
	app.logger.Error("ensure legal case schema", "error", err)
	writeError(w, http.StatusInternalServerError, "legal_case_schema_failed", "No fue posible preparar el expediente legal.")
}

func (app *application) agentCreateLegalCaseLink(w http.ResponseWriter, r *http.Request) {
	person := currentPrincipal(r)
	if !requireScope(w, person, "property:read") || !requireScope(w, person, "document:write") {
		return
	}
	app.createLegalCaseLink(w, r)
}

func validLegalCaseToken(token string) bool {
	if !strings.HasPrefix(token, "lc_") || len(token) != 46 {
		return false
	}
	for _, character := range token[3:] {
		if (character < 'a' || character > 'z') && (character < 'A' || character > 'Z') &&
			(character < '0' || character > '9') && character != '-' && character != '_' {
			return false
		}
	}
	return true
}

func (app *application) recordLegalCaseAccess(r *http.Request, access legalCaseAccess, eventType, documentID string) error {
	_, err := app.db.Exec(r.Context(), `
		WITH accessed AS (
			UPDATE legal_case_links SET last_accessed_at=now(),
				access_count=access_count + CASE WHEN $2='case_viewed' THEN 1 ELSE 0 END
			WHERE id=$1 RETURNING id
		)
		INSERT INTO legal_case_access_events (legal_case_link_id,event_type,document_id)
		SELECT id,$2,NULLIF($3,'')::uuid FROM accessed
	`, access.LinkID, eventType, documentID)
	return err
}

func (app *application) viewLegalCase(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	access, err := app.authenticateLegalCase(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid_legal_case_access", "El enlace legal no es válido, expiró o fue revocado.")
		return
	}
	var propertyName, address, commune, region string
	if err := app.db.QueryRow(r.Context(), `
		SELECT name,address_line,commune,region FROM properties
		WHERE id=$1 AND organization_id=$2 AND status <> 'archived'
	`, access.PropertyID, access.OrganizationID).Scan(&propertyName, &address, &commune, &region); err != nil {
		writeError(w, http.StatusNotFound, "legal_case_not_found", "El expediente ya no está disponible.")
		return
	}
	leases, err := app.loadLegalCaseLeases(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	charges, err := app.loadLegalCaseCharges(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	payments, err := app.loadLegalCasePayments(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	observations, err := app.loadLegalCaseObservations(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	incidents, err := app.loadLegalCaseIncidents(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	documents, err := app.loadLegalCaseDocuments(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	applications, err := app.loadLegalCaseApplications(r, access)
	if err != nil {
		app.writeLegalCaseLoadError(w, err)
		return
	}
	if err := app.recordLegalCaseAccess(r, access, "case_viewed", ""); err != nil {
		app.logger.Error("record legal case access", "error", err, "link_id", access.LinkID)
		writeError(w, http.StatusInternalServerError, "legal_case_access_log_failed", "No fue posible registrar el acceso al expediente.")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"share":    map[string]any{"lawyer_name": access.LawyerName, "expires_at": access.ExpiresAt},
		"property": map[string]string{"name": propertyName, "address_line": address, "commune": commune, "region": region},
		"leases":   leases, "charges": charges, "payments": payments, "observations": observations,
		"incidents": incidents, "documents": documents, "applications": applications,
		"generated_at": time.Now(),
	})
}

func (app *application) writeLegalCaseLoadError(w http.ResponseWriter, err error) {
	app.logger.Error("read legal case", "error", err)
	writeError(w, http.StatusInternalServerError, "legal_case_read_failed", "No fue posible cargar el expediente legal.")
}

func (app *application) loadLegalCaseLeases(r *http.Request, access legalCaseAccess) ([]legalCaseLease, error) {
	rows, err := app.db.Query(r.Context(), `
		SELECT lease.id,tenant.name,to_char(lease.starts_on,'YYYY-MM-DD'),COALESCE(to_char(lease.ends_on,'YYYY-MM-DD'),''),
		       lease.status,lease.rent_amount_minor,lease.currency_code,lease.payment_day,
		       COALESCE(schedule.schedule_kind,'contractual'),COALESCE(schedule.agreement_notes,''),COALESCE(lease.special_terms,''),
		       lease.vacate_notice_months,lease.vacate_notice_days
		FROM leases lease JOIN tenants tenant ON tenant.id=lease.tenant_id
		LEFT JOIN LATERAL (
			SELECT schedule_kind,agreement_notes FROM lease_payment_schedules
			WHERE lease_id=lease.id ORDER BY installment_number LIMIT 1
		) schedule ON true
		WHERE lease.organization_id=$1 AND lease.property_id=$2
		ORDER BY lease.starts_on DESC
	`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]legalCaseLease, 0)
	for rows.Next() {
		var item legalCaseLease
		if err := rows.Scan(&item.ID, &item.TenantName, &item.StartsOn, &item.EndsOn, &item.Status,
			&item.RentAmountMinor, &item.CurrencyCode, &item.PaymentDay, &item.ScheduleKind, &item.AgreementNotes,
			&item.SpecialTerms, &item.VacateNoticeMonths, &item.VacateNoticeDays); err != nil {
			return nil, err
		}
		item.Installments = make([]leaseInstallmentResponse, 0)
		scheduleRows, err := app.db.Query(r.Context(), `SELECT installment_number,due_day,expected_amount_minor FROM lease_payment_schedules WHERE lease_id=$1 ORDER BY installment_number`, item.ID)
		if err != nil {
			return nil, err
		}
		for scheduleRows.Next() {
			var installment leaseInstallmentResponse
			if err := scheduleRows.Scan(&installment.InstallmentNumber, &installment.DueDay, &installment.ExpectedAmountMinor); err != nil {
				scheduleRows.Close()
				return nil, err
			}
			item.Installments = append(item.Installments, installment)
		}
		if err := scheduleRows.Err(); err != nil {
			scheduleRows.Close()
			return nil, err
		}
		scheduleRows.Close()
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCaseCharges(r *http.Request, access legalCaseAccess) ([]chargeResponse, error) {
	rows, err := app.db.Query(r.Context(), `SELECT id,period,charge_type,concept,to_char(due_date,'YYYY-MM-DD'),original_amount_minor,balance_minor,currency_code,status,COALESCE(notes,''),version FROM charges WHERE organization_id=$1 AND property_id=$2 ORDER BY period DESC,due_date DESC`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]chargeResponse, 0)
	for rows.Next() {
		var item chargeResponse
		if err := rows.Scan(&item.ID, &item.Period, &item.ChargeType, &item.Concept, &item.DueDate, &item.OriginalAmountMinor, &item.BalanceMinor, &item.CurrencyCode, &item.Status, &item.Notes, &item.Version); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCasePayments(r *http.Request, access legalCaseAccess) ([]paymentResponse, error) {
	rows, err := app.db.Query(r.Context(), `
		SELECT payment.id,COALESCE(allocation.charge_id::text,''),payment.payer_name,to_char(payment.payment_date,'YYYY-MM-DD'),
		       payment.amount_minor,payment.currency_code,payment.payment_method,COALESCE(payment.bank_reference,''),payment.status,
		       payment.timing_status,COALESCE(payment.observations,''),COALESCE(payment.supporting_document_id::text,''),
		       to_char(payment.created_at,'YYYY-MM-DD HH24:MI'),payment.version,COALESCE(payment.planned_installment_number,0),
		       COALESCE(to_char(payment.planned_due_date,'YYYY-MM-DD'),''),COALESCE(schedule.expected_amount_minor,0)
		FROM payments payment
		LEFT JOIN payment_allocations allocation ON allocation.payment_id=payment.id
		LEFT JOIN lease_payment_schedules schedule ON schedule.lease_id=payment.lease_id AND schedule.installment_number=payment.planned_installment_number
		WHERE payment.organization_id=$1 AND payment.property_id=$2
		ORDER BY payment.payment_date DESC,payment.created_at DESC
	`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]paymentResponse, 0)
	for rows.Next() {
		var item paymentResponse
		if err := rows.Scan(&item.ID, &item.ChargeID, &item.PayerName, &item.PaymentDate, &item.AmountMinor, &item.CurrencyCode, &item.PaymentMethod, &item.BankReference, &item.Status, &item.TimingStatus, &item.Observations, &item.DocumentID, &item.CreatedAt, &item.Version, &item.InstallmentNumber, &item.PlannedDueDate, &item.ExpectedAmountMinor); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCaseObservations(r *http.Request, access legalCaseAccess) ([]observationResponse, error) {
	rows, err := app.db.Query(r.Context(), `SELECT observation.id,observation.category,observation.content,to_char(observation.observed_at,'YYYY-MM-DD HH24:MI'),creator.name FROM rental_observations observation JOIN users creator ON creator.id=observation.created_by WHERE observation.organization_id=$1 AND observation.property_id=$2 ORDER BY observation.observed_at DESC`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]observationResponse, 0)
	for rows.Next() {
		var item observationResponse
		if err := rows.Scan(&item.ID, &item.Category, &item.Content, &item.ObservedAt, &item.CreatedBy); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCaseDocuments(r *http.Request, access legalCaseAccess) ([]legalCaseDocument, error) {
	rows, err := app.db.Query(r.Context(), `
		SELECT id,document_type,display_name,original_name,mime_type,size_bytes,sha256,tags,status,
		       COALESCE(to_char(document_date,'YYYY-MM-DD'),''),COALESCE(period,''),COALESCE(issuer,''),
		       COALESCE(amount_minor,0),COALESCE(currency_code,'CLP'),confidentiality,created_at
		FROM documents WHERE organization_id=$1 AND property_id=$2
		  AND status IN ('uploaded','pending_review','verified')
		ORDER BY COALESCE(document_date,created_at::date) DESC,created_at DESC
	`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]legalCaseDocument, 0)
	for rows.Next() {
		var item legalCaseDocument
		if err := rows.Scan(&item.ID, &item.DocumentType, &item.DisplayName, &item.OriginalName, &item.MimeType, &item.SizeBytes, &item.SHA256, &item.Tags, &item.Status, &item.DocumentDate, &item.Period, &item.Issuer, &item.AmountMinor, &item.CurrencyCode, &item.Confidentiality, &item.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCaseApplications(r *http.Request, access legalCaseAccess) ([]legalCaseApplication, error) {
	rows, err := app.db.Query(r.Context(), `SELECT id,full_name,status,commercial_report_provenance_confirmed,notes,created_at FROM tenant_applications WHERE organization_id=$1 AND property_id=$2 ORDER BY created_at DESC`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]legalCaseApplication, 0)
	for rows.Next() {
		var item legalCaseApplication
		if err := rows.Scan(&item.ID, &item.FullName, &item.Status, &item.CommercialCheck, &item.Notes, &item.CreatedAt); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) loadLegalCaseIncidents(r *http.Request, access legalCaseAccess) ([]legalCaseIncident, error) {
	rows, err := app.db.Query(r.Context(), `SELECT id,reference,title,summary,status,priority,habitability,to_char(event_date,'YYYY-MM-DD') FROM incidents WHERE organization_id=$1 AND property_id=$2 ORDER BY event_date DESC,created_at DESC`, access.OrganizationID, access.PropertyID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]legalCaseIncident, 0)
	for rows.Next() {
		var item legalCaseIncident
		if err := rows.Scan(&item.ID, &item.Reference, &item.Title, &item.Summary, &item.Status, &item.Priority, &item.Habitability, &item.EventDate); err != nil {
			return nil, err
		}
		item.Tasks = make([]tenantPortalTask, 0)
		item.Updates = make([]tenantPortalUpdate, 0)
		item.Documents = make([]tenantPortalIncidentDocument, 0)
		taskRows, err := app.db.Query(r.Context(), `SELECT id,title,priority,status,to_char(due_on,'YYYY-MM-DD') FROM incident_tasks WHERE incident_id=$1 ORDER BY due_on NULLS LAST,created_at`, item.ID)
		if err != nil {
			return nil, err
		}
		for taskRows.Next() {
			var task tenantPortalTask
			if err := taskRows.Scan(&task.ID, &task.Title, &task.Priority, &task.Status, &task.DueOn); err != nil {
				taskRows.Close()
				return nil, err
			}
			item.Tasks = append(item.Tasks, task)
		}
		if err := taskRows.Err(); err != nil {
			taskRows.Close()
			return nil, err
		}
		taskRows.Close()
		updateRows, err := app.db.Query(r.Context(), `SELECT id,update_type,content,occurred_at FROM incident_updates WHERE incident_id=$1 ORDER BY occurred_at DESC,created_at DESC`, item.ID)
		if err != nil {
			return nil, err
		}
		for updateRows.Next() {
			var update tenantPortalUpdate
			if err := updateRows.Scan(&update.ID, &update.UpdateType, &update.Content, &update.OccurredAt); err != nil {
				updateRows.Close()
				return nil, err
			}
			item.Updates = append(item.Updates, update)
		}
		if err := updateRows.Err(); err != nil {
			updateRows.Close()
			return nil, err
		}
		updateRows.Close()
		documentRows, err := app.db.Query(r.Context(), `SELECT document.id,document.display_name,document.original_name,document.mime_type,COALESCE(to_char(document.document_date,'YYYY-MM-DD'),'') FROM incident_documents incident_document JOIN documents document ON document.id=incident_document.document_id WHERE incident_document.incident_id=$1 AND document.organization_id=$2 AND document.property_id=$3 AND document.status IN ('uploaded','pending_review','verified') ORDER BY COALESCE(document.document_date,document.created_at::date) DESC`, item.ID, access.OrganizationID, access.PropertyID)
		if err != nil {
			return nil, err
		}
		for documentRows.Next() {
			var document tenantPortalIncidentDocument
			if err := documentRows.Scan(&document.ID, &document.DisplayName, &document.OriginalName, &document.MimeType, &document.DocumentDate); err != nil {
				documentRows.Close()
				return nil, err
			}
			item.Documents = append(item.Documents, document)
		}
		if err := documentRows.Err(); err != nil {
			documentRows.Close()
			return nil, err
		}
		documentRows.Close()
		items = append(items, item)
	}
	return items, rows.Err()
}

func (app *application) downloadLegalCaseDocument(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	access, err := app.authenticateLegalCase(r)
	if err != nil {
		writeError(w, http.StatusUnauthorized, "invalid_legal_case_access", "El enlace legal no es válido, expiró o fue revocado.")
		return
	}
	documentID := chi.URLParam(r, "documentID")
	var storageKey, originalName, mimeType string
	err = app.db.QueryRow(r.Context(), `
		SELECT storage_key,original_name,mime_type FROM documents
		WHERE id=$1 AND organization_id=$2 AND property_id=$3
		  AND status IN ('uploaded','pending_review','verified')
	`, documentID, access.OrganizationID, access.PropertyID).Scan(&storageKey, &originalName, &mimeType)
	if errors.Is(err, pgx.ErrNoRows) {
		writeError(w, http.StatusNotFound, "document_not_found", "El documento no pertenece a este expediente o ya no está disponible.")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "document_read_failed", "No fue posible consultar el documento.")
		return
	}
	object, err := app.storage.Get(r.Context(), storageKey)
	if err != nil {
		app.logger.Error("read legal case document", "error", err, "document_id", documentID)
		writeError(w, http.StatusBadGateway, "storage_read_failed", "No fue posible descargar el documento.")
		return
	}
	defer object.Close()
	if err := app.recordLegalCaseAccess(r, access, "document_downloaded", documentID); err != nil {
		writeError(w, http.StatusInternalServerError, "legal_case_access_log_failed", "No fue posible registrar la descarga.")
		return
	}
	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": originalName}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if _, err := io.Copy(w, object); err != nil {
		app.logger.Warn("stream legal case document", "error", err, "document_id", documentID)
	}
}
