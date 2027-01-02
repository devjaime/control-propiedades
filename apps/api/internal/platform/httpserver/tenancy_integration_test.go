package httpserver

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type memoryStorage struct{ objects map[string][]byte }

func (s *memoryStorage) Put(_ context.Context, key string, body io.Reader, _ int64, _ string) error {
	content, err := io.ReadAll(body)
	s.objects[key] = content
	return err
}
func (s *memoryStorage) Get(_ context.Context, key string) (io.ReadCloser, error) {
	return io.NopCloser(bytes.NewReader(s.objects[key])), nil
}
func (s *memoryStorage) Delete(_ context.Context, key string) error {
	delete(s.objects, key)
	return nil
}

type tenancyFixture struct {
	t       *testing.T
	db      *pgxpool.Pool
	handler http.Handler
	cookie  *http.Cookie
	token   string
}

func newTenancyFixture(t *testing.T) *tenancyFixture {
	t.Helper()
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("TEST_DATABASE_URL no está definida")
	}
	ctx := context.Background()
	config, err := pgxpool.ParseConfig(databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	admin, err := pgxpool.NewWithConfig(ctx, config.Copy())
	if err != nil {
		t.Fatal(err)
	}
	schema := "test_" + randomHex(6)
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE")
		admin.Close()
	})
	config.ConnConfig.RuntimeParams["search_path"] = schema + ",public"
	db, err := pgxpool.NewWithConfig(ctx, config)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	files, _ := filepath.Glob("../../../../../migrations/*.sql")
	sort.Strings(files)
	if len(files) == 0 {
		t.Fatal("no se encontraron migraciones")
	}
	for _, file := range files {
		content, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		up, _, _ := strings.Cut(string(content), "-- +goose Down")
		if _, err := db.Exec(ctx, up); err != nil {
			t.Fatalf("%s: %v", filepath.Base(file), err)
		}
	}
	f := &tenancyFixture{t: t, db: db}
	f.handler = NewApplication(slog.New(slog.NewTextHandler(io.Discard, nil)), db, &memoryStorage{objects: map[string][]byte{}},
		Options{CookieName: "session", SessionTTL: time.Hour, PublicWebURL: "https://web.test", MaxUploadBytes: 1 << 20})
	return f
}

func (f *tenancyFixture) call(method, path string, body any, want int) map[string]any {
	f.t.Helper()
	payload, _ := json.Marshal(body)
	request := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(payload))
	if strings.HasPrefix(path, "/agent/") {
		request.Header.Set("Authorization", "Bearer "+f.token)
	} else if f.cookie != nil {
		request.AddCookie(f.cookie)
	}
	recorder := httptest.NewRecorder()
	f.handler.ServeHTTP(recorder, request)
	if recorder.Code != want {
		f.t.Fatalf("%s %s = %d, want %d: %s", method, path, recorder.Code, want, recorder.Body)
	}
	for _, cookie := range recorder.Result().Cookies() {
		f.cookie = cookie
	}
	result := map[string]any{}
	_ = json.Unmarshal(recorder.Body.Bytes(), &result)
	return result
}

func (f *tenancyFixture) count(query string, args ...any) int {
	f.t.Helper()
	var value int
	if err := f.db.QueryRow(context.Background(), query, args...).Scan(&value); err != nil {
		f.t.Fatal(err)
	}
	return value
}

func TestAgentChangesTenant(t *testing.T) {
	f := newTenancyFixture(t)
	f.call("POST", "/auth/register", map[string]any{"name": "Propietario Prueba", "email": "prueba@example.com", "password": "clave-de-prueba-123", "organization_name": "Org Prueba"}, 201)
	propertyID := f.call("POST", "/properties", map[string]any{"name": "Casa Prueba", "property_type": "house", "usage": "rental", "address_line": "Calle 1", "commune": "Coquimbo", "region": "Coquimbo"}, 201)["property"].(map[string]any)["id"].(string)
	f.token = f.call("POST", "/agent-tokens", map[string]any{"name": "Agente prueba"}, 201)["token"].(map[string]any)["token"].(string)
	base := "/agent/properties/" + propertyID

	now := time.Now()
	month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	period := month.Format("2006-01")
	lease := func(name, identifier, startsOn string) map[string]any {
		return map[string]any{"tenant_name": name, "tenant_identifier": identifier, "starts_on": startsOn, "rent_amount_minor": 500000, "payment_day": 5, "confirm": true}
	}

	// Writes need confirm=true.
	unconfirmed := lease("Arrendatario Uno", "11.111.111-1", month.AddDate(0, -3, 0).Format("2006-01-02"))
	delete(unconfirmed, "confirm")
	f.call("POST", base+"/lease", unconfirmed, 422)
	unconfirmed["confirm"] = true
	firstLease := f.call("POST", base+"/lease", unconfirmed, 201)["lease"].(map[string]any)["id"].(string)

	// The calendar creates this month and the next two; the first tenant pays one of them.
	charges := f.call("GET", base+"/rental-ledger?period="+period, nil, 200)["charges"].([]any)
	chargeID := charges[0].(map[string]any)["id"].(string)
	ctx := context.Background()
	var documentID string
	if err := f.db.QueryRow(ctx, `INSERT INTO documents (organization_id,property_id,document_type,display_name,original_name,storage_key,mime_type,size_bytes,sha256,status,uploaded_by)
		SELECT organization_id,$1,'bank_receipt','Comprobante','c.pdf','k','application/pdf',1,repeat('a',64),'uploaded',user_id FROM memberships RETURNING id`, propertyID).Scan(&documentID); err != nil {
		t.Fatal(err)
	}
	payment := f.call("POST", base+"/payments/from-document", map[string]any{"charge_id": chargeID, "amount_minor": 500000, "payment_date": now.Format("2006-01-02"), "payment_method": "bank_transfer", "document_id": documentID, "confirm": true}, 201)["payment"].(map[string]any)
	f.call("POST", "/agent/payments/"+payment["id"].(string)+"/confirm", map[string]any{"version": 1}, 200)

	// The broker is owed half of the first rent once, and 5% of what was received.
	terms := map[string]any{"broker_name": "Corredora Prueba", "brokerage_percent": 50, "administration_percent": 5, "confirm": true}
	f.call("PUT", base+"/broker-mandates", terms, 200)
	mandate := f.call("GET", base+"/broker-mandates", nil, 200)["mandates"].([]any)[0].(map[string]any)
	fees := mandate["fees"].([]any)
	if len(fees) != 2 || fees[0].(map[string]any)["pending_minor"] != float64(250000) || fees[1].(map[string]any)["pending_minor"] != float64(25000) {
		t.Fatalf("broker fees = %v", fees)
	}
	pay := map[string]any{"fee_type": "administration", "period": period, "amount_minor": 25000, "paid_on": now.Format("2006-01-02"), "confirm": true}
	payPath := "/agent/broker-mandates/" + mandate["id"].(string) + "/payments"
	f.call("POST", payPath, pay, 201)
	f.call("POST", payPath, pay, 409)
	terms["administration_percent"] = 7.5
	f.call("PUT", base+"/broker-mandates", terms, 200)
	fees = f.call("GET", base+"/broker-mandates", nil, 200)["mandates"].([]any)[0].(map[string]any)["fees"].([]any)
	if got := fees[1].(map[string]any)["pending_minor"]; got != float64(12500) {
		t.Fatalf("pending after the new percentage = %v, want 12500", got)
	}

	portal := func() (string, string) {
		link := f.call("POST", base+"/tenant-portal", map[string]any{"confirm": true}, 201)["link"].(map[string]any)
		return "/public/tenant-portals/" + link["public_token"].(string) + "/view", link["access_key"].(string)
	}
	oldPortal, oldKey := portal()
	if documents := f.call("POST", oldPortal, map[string]any{"access_key": oldKey}, 200)["payment_documents"].([]any); len(documents) != 2 {
		t.Fatalf("first tenant sees %d documents, want receipt and proof", len(documents))
	}

	// Closing cancels only future unpaid rent and shuts the portal.
	ended := f.call("PATCH", "/agent/leases/"+firstLease+"/end", map[string]any{"ended_on": now.Format("2006-01-02"), "reason": "Cambio de arrendatario", "status": "ended", "confirm": true}, 200)
	if ended["cancelled_charges"] != float64(2) {
		t.Fatalf("cancelled_charges = %v, want 2", ended["cancelled_charges"])
	}
	f.call("POST", oldPortal, map[string]any{"access_key": oldKey}, 401)
	if got := f.count(`SELECT count(*) FROM charges WHERE id=$1 AND status='paid'`, chargeID); got != 1 {
		t.Fatal("the paid month must stay paid")
	}

	// The new tenant starts clean.
	nextMonth := month.AddDate(0, 1, 0)
	f.call("POST", base+"/lease", lease("Arrendatario Dos", "22.222.222-2", nextMonth.Format("2006-01-02")), 201)
	ledger := f.call("GET", base+"/rental-ledger?period="+nextMonth.Format("2006-01"), nil, 200)
	if got := ledger["charges"].([]any); len(got) != 1 || got[0].(map[string]any)["status"] != "pending" {
		t.Fatalf("new tenant charges = %v, want one pending rent", got)
	}
	newPortal, newKey := portal()
	view := f.call("POST", newPortal, map[string]any{"access_key": newKey}, 200)
	if got := view["payment_documents"].([]any); len(got) != 0 {
		t.Fatalf("new tenant sees %d documents of the previous tenant", len(got))
	}
	if got := view["rent_summary"].(map[string]any)["last_paid_period"]; got != "" {
		t.Fatalf("new tenant sees the previous tenant's last paid period %v", got)
	}
	download := strings.TrimSuffix(newPortal, "/view") + "/documents/" + documentID + "/download"
	f.call("POST", download, map[string]any{"access_key": newKey}, 404)

	leases := f.call("GET", base+"/leases", nil, 200)["leases"].([]any)
	if len(leases) != 2 || leases[0].(map[string]any)["status"] != "active" || leases[1].(map[string]any)["status"] != "ended" {
		t.Fatalf("leases = %v", leases)
	}
	if got := f.count(`SELECT count(*) FROM audit_events WHERE action IN ('lease.ended','lease.created') AND actor_type='agent'`); got != 3 {
		t.Fatalf("agent lease audit events = %d, want 3", got)
	}

	// A credential issued before this release cannot touch leases.
	if _, err := f.db.Exec(ctx, `UPDATE api_tokens SET scopes=ARRAY['property:read','rent:read','rent:write']`); err != nil {
		t.Fatal(err)
	}
	f.call("GET", base+"/leases", nil, 403)
	f.call("POST", base+"/lease", lease("Otro", "", nextMonth.Format("2006-01-02")), 403)
}

func TestNewLeaseClosesLeftoverPortal(t *testing.T) {
	f := newTenancyFixture(t)
	f.call("POST", "/auth/register", map[string]any{"name": "Propietario Prueba", "email": "prueba@example.com", "password": "clave-de-prueba-123", "organization_name": "Org Prueba"}, 201)
	propertyID := f.call("POST", "/properties", map[string]any{"name": "Casa Prueba", "property_type": "house", "usage": "rental", "address_line": "Calle 1", "commune": "Coquimbo", "region": "Coquimbo"}, 201)["property"].(map[string]any)["id"].(string)
	f.call("POST", fmt.Sprintf("/properties/%s/tenant-portal", propertyID), map[string]any{}, 201)
	f.call("POST", fmt.Sprintf("/properties/%s/lease", propertyID), map[string]any{"tenant_name": "Arrendatario Dos", "starts_on": "2026-01-01", "rent_amount_minor": 400000, "payment_day": 5}, 201)
	if got := f.count(`SELECT count(*) FROM tenant_portal_links WHERE status='active'`); got != 0 {
		t.Fatal("a link from before the lease must be revoked")
	}
}

func TestRentChargesMatchLeasePeriods(t *testing.T) {
	for _, test := range []struct {
		startsOn, endsOn string
		want             int
	}{
		{"2026-12-02", "2027-12-01", 12},
		{"2026-01-01", "2026-12-31", 12},
		{"2026-01-31", "2026-02-28", 2},
	} {
		t.Run(test.startsOn, func(t *testing.T) {
			f := newTenancyFixture(t)
			f.call("POST", "/auth/register", map[string]any{"name": "Propietario Prueba", "email": "prueba@example.com", "password": "clave-de-prueba-123", "organization_name": "Org Prueba"}, 201)
			propertyID := f.call("POST", "/properties", map[string]any{"name": "Casa Prueba", "property_type": "house", "usage": "rental", "address_line": "Calle 1", "commune": "Coquimbo", "region": "Coquimbo"}, 201)["property"].(map[string]any)["id"].(string)
			f.call("POST", "/properties/"+propertyID+"/lease", map[string]any{"tenant_name": "Arrendatario", "starts_on": test.startsOn, "ends_on": test.endsOn, "rent_amount_minor": 400000, "payment_day": 5}, 201)
			start, _ := time.Parse("2006-01-02", test.startsOn)
			month := time.Date(start.Year(), start.Month(), 1, 0, 0, 0, 0, time.UTC)
			for offset := 0; offset <= 12; offset += 3 {
				f.call("GET", "/properties/"+propertyID+"/rental-ledger?period="+month.AddDate(0, offset, 0).Format("2006-01"), nil, 200)
			}
			if got := f.count(`SELECT count(*) FROM charges WHERE charge_type='rent'`); got != test.want {
				t.Fatalf("rent charges = %d, want %d", got, test.want)
			}
		})
	}
}
