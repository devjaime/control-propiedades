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
