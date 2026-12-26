package main

import (
	"bufio"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"ovis.sh/connection/internal/lab"
	"ovis.sh/connection/pc"
	"ovis.sh/connection/tunnel"
)

type said struct {
	Lines []pc.Line
	pc.Pc
}

// starts runs the program as an Ovis with this address does, and gives what tells it things and what it says.
func starts(t *testing.T, relay, to string) (func(any), <-chan said) {
	in, say := io.Pipe()
	hear, out := io.Pipe()
	all := make(chan said, 100)
	go func() { pc.Run(in, out, reaches); out.Close() }()
	go func() {
		for lines := bufio.NewScanner(hear); lines.Scan(); {
			var one said
			json.Unmarshal(lines.Bytes(), &one)
			all <- one
		}
	}()
	t.Cleanup(func() { say.Close() })
	tells := func(what any) { json.NewEncoder(say).Encode(what) }
	tells(map[string]any{"secret": secret().String(), "shared": secret().String(), "relays": []string{relay}, "to": to, "pass": "sesame"})
	return tells, all
}

func secret() (s tunnel.Secret) {
	rand.Read(s[:])
	return s
}

// until gives the first thing said of which ok holds.
func until(t *testing.T, all <-chan said, what string, ok func(said) bool) said {
	t.Helper()
	for late := time.After(30 * time.Second); ; {
		select {
		case one := <-all:
			if ok(one) {
				return one
			}
		case <-late:
			t.Fatal("never heard that " + what)
		}
	}
}

func status(at string, header http.Header) int {
	r, _ := http.NewRequest("GET", at, nil)
	r.Header = header
	res, err := http.DefaultClient.Do(r)
	if err != nil {
		return 0
	}
	res.Body.Close()
	return res.StatusCode
}

func TestAPCReachesAnotherOne(t *testing.T) {
	relay, moved := lab.NewRelay(t).Name, make(chan string, 1)
	there := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/way" {
			at := <-moved
			moved <- at
			fmt.Fprintf(w, `{"addresses":[%q]}`, at)
		}
	}))
	defer there.Close()
	tellsThere, saysThere := starts(t, relay, there.Listener.Addr().String())
	at := until(t, saysThere, "it is up", func(s said) bool { return len(s.Lines) == 1 && s.Lines[0].Up }).Lines[0].Address
	moved <- at + "?" // which shows that this one is kept from then on

	tells, says := starts(t, relay, "127.0.0.1:1")
	mine := secret()
	tellsThere(map[string]any{"keys": []string{mine.Key().String()}})
	tells(map[string]any{"pcs": map[string]any{"attic": map[string]any{"secret": mine.String(), "addresses": []string{at}}}})
	var state struct{ Phase, Door string }
	until(t, says, "it stands, and where that PC is from now on", func(s said) bool {
		json.Unmarshal(s.State, &state)
		return s.Pc.Pc == "attic" && state.Phase == "connected" && string(s.Addresses) == fmt.Sprintf("[%q]", at+"?")
	})
	if got := status(state.Door+"/v1/list", nil); got != http.StatusOK {
		t.Fatal("through its door:", got)
	}
	// a program that found the port, and a page
	if a, b := status(state.Door[:strings.LastIndex(state.Door, "/")]+"/v1/list", nil), status(state.Door+"/v1/list", http.Header{"Origin": {"https://evil.example"}}); a != http.StatusNotFound || b != http.StatusNotFound {
		t.Fatal("somebody else at its door:", a, b)
	}

	// however long a line is, the program hears it, goes on, and has no more to dial than a PC can have
	flood := make([]string, 400_000)
	for i := range flood {
		flood[i] = fmt.Sprint("tcflood", i)
	}
	tells(map[string]any{"pcs": map[string]any{"attic": map[string]any{"secret": mine.String(), "addresses": []string{at}}, "flood": map[string]any{"secret": secret().String(), "addresses": flood}}})
	until(t, says, "it knows a few of them", func(s said) bool {
		var few []string
		json.Unmarshal(s.Addresses, &few)
		return s.Pc.Pc == "flood" && len(few) == 8
	})
	if got := status(state.Door+"/v1/list", nil); got != http.StatusOK {
		t.Fatal("through its door, after a long line:", got)
	}

	tells(map[string]any{"pcs": map[string]any{}})
	until(t, says, "it is gone", func(s said) bool { return s.Pc.Pc == "attic" && strings.Contains(string(s.State), "off") })
	if got := status(state.Door+"/v1/list", nil); got != 0 {
		t.Fatal("at the door of a PC that is gone:", got)
	}
}
