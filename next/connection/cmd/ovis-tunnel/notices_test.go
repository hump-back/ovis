package main

import (
	"os"
	"os/exec"
	"strings"
	"testing"
)

// Whoever moves Tailcat may bring in what the notices do not name yet.
func TestTheNoticesNameWhatIsBuiltIn(t *testing.T) {
	notices, err := os.ReadFile("../../../../THIRD_PARTY_NOTICES.md")
	if err != nil {
		t.Fatal(err)
	}
	at, err := exec.Command("go", "list", "-m", "-f", "{{.Dir}}", "github.com/tailscale/tailcat").Output()
	if err != nil {
		t.Fatal(err)
	}
	tags, err := os.ReadFile(strings.TrimSpace(string(at)) + "/build-tags.txt")
	if err != nil {
		t.Fatal(err)
	}
	seen := map[string]bool{"ovis.sh/connection": true, "": true}
	for _, built := range []struct{ system, of string }{{"linux", "."}, {"darwin", "."}, {"android", "../../phone"}, {"ios", "../../phone"}} {
		list := exec.Command("go", "list", "-deps", "-tags", strings.TrimSpace(string(tags)), "-f", "{{with .Module}}{{.Path}}{{end}}", built.of)
		list.Env = append(os.Environ(), "GOOS="+built.system, "GOARCH=arm64", "CGO_ENABLED=0")
		modules, err := list.Output()
		if err != nil {
			t.Fatalf("%s: %v", built.system, err)
		}
		for module := range strings.Lines(string(modules)) {
			module = strings.TrimSpace(module)
			if !seen[module] && !strings.Contains(string(notices), "`"+module+"`") {
				t.Errorf("THIRD_PARTY_NOTICES.md does not name %s: add its licence and copyright notice there", module)
			}
			seen[module] = true
		}
	}
	if len(seen) < 20 {
		t.Errorf("only %d modules", len(seen))
	}
}
