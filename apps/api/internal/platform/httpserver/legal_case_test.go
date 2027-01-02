package httpserver

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestValidLegalCaseToken(t *testing.T) {
	tests := []struct {
		name  string
		token string
		want  bool
	}{
		{name: "valid", token: "lc_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG", want: true},
		{name: "tenant portal token", token: "0123456789abcdefghijklmnopqrstuvwxyzABCDEFG", want: false},
		{name: "too short", token: "lc_short", want: false},
		{name: "invalid character", token: "lc_0123456789abcdefghijklmnopqrstuvwxyzABCDEF!", want: false},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if got := validLegalCaseToken(test.token); got != test.want {
				t.Fatalf("validLegalCaseToken(%q) = %t; want %t", test.token, got, test.want)
			}
		})
	}
}

func TestLegalCaseRouteRejectsMalformedTokenWithoutDatabaseLookup(t *testing.T) {
	handler := NewApplication(slog.New(slog.NewTextHandler(io.Discard, nil)), nil, nil, Options{
		WebOrigin:    "http://localhost:3000",
		PublicWebURL: "http://localhost:3000",
	})
	request := httptest.NewRequest(http.MethodPost, "/api/v1/public/legal-cases/not-a-secret/view", strings.NewReader("{}"))
	response := httptest.NewRecorder()

	handler.ServeHTTP(response, request)

	if response.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d; want %d", response.Code, http.StatusUnauthorized)
	}
	if response.Header().Get("Cache-Control") != "private, no-store" {
		t.Fatalf("Cache-Control = %q; want private, no-store", response.Header().Get("Cache-Control"))
	}
	if response.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q; want no-referrer", response.Header().Get("Referrer-Policy"))
	}
}

func TestLegalCaseLinkLifecycle(t *testing.T) {
	f := newTenancyFixture(t)
	f.call("POST", "/auth/register", map[string]any{"name": "Propietario Prueba", "email": "legal@example.com", "password": "clave-de-prueba-123", "organization_name": "Org Legal"}, 201)
	propertyID := f.call("POST", "/properties", map[string]any{"name": "Casa Legal", "property_type": "house", "usage": "rental", "address_line": "Calle 1", "commune": "Coquimbo", "region": "Coquimbo"}, 201)["property"].(map[string]any)["id"].(string)
	links := "/properties/" + propertyID + "/legal-case-links"
	link := f.call("POST", links, map[string]any{"lawyer_name": "Estudio Prueba", "expires_days": 7}, 201)["link"].(map[string]any)
	view := "/public/legal-cases/" + strings.TrimPrefix(link["url"].(string), "https://web.test/caso-legal/") + "/view"

	if property := f.call("POST", view, map[string]any{}, 200)["property"].(map[string]any); property["name"] != "Casa Legal" {
		t.Fatalf("property = %v", property)
	}
	listed := f.call("GET", links, nil, 200)["links"].([]any)[0].(map[string]any)
	if listed["access_count"] != float64(1) || listed["url"] != nil {
		t.Fatalf("link = %v", listed)
	}

	f.cookie = nil
	f.call("POST", "/auth/register", map[string]any{"name": "Otra Persona", "email": "otra@example.com", "password": "clave-de-prueba-123", "organization_name": "Otra Org"}, 201)
	f.call("POST", links, map[string]any{"lawyer_name": "Ajeno"}, 404)
	f.call("POST", links+"/"+link["id"].(string)+"/revoke", map[string]any{}, 404)

	f.cookie = nil
	f.call("POST", "/auth/login", map[string]any{"email": "legal@example.com", "password": "clave-de-prueba-123"}, 200)
	f.call("POST", links+"/"+link["id"].(string)+"/revoke", map[string]any{}, 200)
	f.call("POST", view, map[string]any{}, 401)
}
