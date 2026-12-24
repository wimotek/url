package handlers

import (
	"reflect"
	"testing"

	"github.com/wimotek/url/internal/config"
)

func TestShortLinkPrefixValidationAndFormatting(t *testing.T) {
	if got := config.NormalizeShortLinkPrefix(" /GET/ "); got != "get" {
		t.Fatalf("NormalizeShortLinkPrefix = %q, want %q", got, "get")
	}

	if p, errMsg := config.ValidateShortLinkPrefix("/Go/", "/admin"); errMsg != "" || p != "go" {
		t.Fatalf("ValidateShortLinkPrefix(/Go/) = (%q, %q), want (go, empty)", p, errMsg)
	}
	if _, errMsg := config.ValidateShortLinkPrefix("api", "/admin"); errMsg == "" {
		t.Fatalf("expected error for reserved prefix api")
	}
	if _, errMsg := config.ValidateShortLinkPrefix("admin", "/admin"); errMsg == "" {
		t.Fatalf("expected error for prefix colliding with adminPath")
	}

	list, errMsg := config.NormalizeShortLinkPrefixList([]string{"/GET/", "go", "get", ""}, "/admin")
	if errMsg != "" {
		t.Fatalf("NormalizeShortLinkPrefixList unexpected error: %s", errMsg)
	}
	if !reflect.DeepEqual(list, []string{"get", "go"}) {
		t.Fatalf("NormalizeShortLinkPrefixList = %v, want [get go]", list)
	}

	if got := config.FormatShortPath("get", "welcome"); got != "get/welcome" {
		t.Fatalf("FormatShortPath = %q, want get/welcome", got)
	}
	if got := config.FormatShortPath("", "legacy"); got != "legacy" {
		t.Fatalf("FormatShortPath root = %q, want legacy", got)
	}
}

func TestParseShortLinkPath(t *testing.T) {
	active := []string{"get", "go"}

	if prefix, slug, ok := config.ParseShortLinkPath("/get/welcome", active); !ok || prefix != "get" || slug != "welcome" {
		t.Fatalf("ParseShortLinkPath(/get/welcome) = (%q, %q, %v), want (get, welcome, true)", prefix, slug, ok)
	}
	if prefix, slug, ok := config.ParseShortLinkPath("/legacy", active); !ok || prefix != "" || slug != "legacy" {
		t.Fatalf("ParseShortLinkPath(/legacy) = (%q, %q, %v), want (, legacy, true)", prefix, slug, ok)
	}
	if _, _, ok := config.ParseShortLinkPath("/unknown/foo", active); ok {
		t.Fatalf("expected ok=false for unconfigured prefix /unknown/foo")
	}
	if _, _, ok := config.ParseShortLinkPath("/get/a/b", active); ok {
		t.Fatalf("expected ok=false for >2 segment path /get/a/b")
	}
}
