// Package phone is the phone's end of the way to a PC from any network, one for the Android and the iPhone app: it is
// built into them with gomobile, so what it exports has only strings, numbers and one interface.
//
// The page of the app asks a PC through a door on 127.0.0.1, with plain HTTP and WebSockets. Whether the line behind it
// stands, breaks or is made anew is this package's business. A line that is in doubt is thrown away and made anew with
// the same key: there is one way to connect and no half-dead state.
package phone

import (
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"ovis.sh/connection/tunnel"
)

// restAfter is how long the lines stay once the app has left the screen: somebody who only looks something up in
// another app comes back to a line that stands, and what was on its way arrives.
const restAfter = 20 * time.Second

// Listener hears whenever the State of a PC's line is another one.
type Listener interface{ Changed(pc string) }

// kept is what the phone knows of a PC. The secret never leaves it; the PC knows the key that goes with it.
type kept struct {
	Secret    string   `json:"secret"`
	Addresses []string `json:"addresses"`
}

// few leaves of what a PC says of itself, which may be anything, the first addresses that can be some. Each is dialled at
// every attempt; one for each relay is all that a PC has, of about 250 letters.
func few(addresses []string) []string {
	some := []string{}
	for _, one := range addresses {
		if len(some) < 8 && len(one) <= 1024 && !slices.Contains(some, one) {
			some = append(some, one)
		}
	}
	return some
}

// Ways holds the lines to the PCs of this phone.
type Ways struct {
	file, origin string
	hears        Listener

	mu     sync.Mutex
	lines  map[string]*line
	asleep time.Time // when the app left the screen, zero while it is there
	rests  bool      // that was a while ago
}

// NewWays reads what is kept in dir, which must be the app's own and in no backup. Only pages of origin may ask.
func NewWays(dir, origin string, hears Listener) (*Ways, error) {
	p := &Ways{file: filepath.Join(dir, "ways.json"), origin: origin, hears: hears, lines: map[string]*line{}}
	b, err := os.ReadFile(p.file)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	all := map[string]kept{}
	json.Unmarshal(b, &all) // a damaged file costs new keys, which the PC takes over the way it has today
	for id, k := range all {
		p.lines[id] = newLine(p, id, k)
	}
	return p, nil
}

// Held is Ways of a program on a PC, which reaches other PCs as a phone does. It keeps nothing on the disk and has no page:
// which PCs there are it is told (Are), and changed is told of a PC whose State or Addresses is another one.
func Held(changed func(pc string)) *Ways {
	return &Ways{hears: told(changed), lines: map[string]*line{}}
}

type told func(pc string)

func (t told) Changed(pc string) { t(pc) }

// Are says which PCs there are from now on, as JSON: {"id": {"secret": "…", "addresses": ["…"]}}. All of them are reached. One
// whose secret is the same stays as it is.
func (p *Ways) Are(pcs string) error {
	all := map[string]kept{}
	if err := json.Unmarshal([]byte(pcs), &all); err != nil {
		return err
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for id, one := range p.lines {
		if all[id].Secret != one.kept.Secret {
			delete(p.lines, id)
			one.endLocked()
		}
	}
	for id, k := range all {
		if p.lines[id] != nil {
			continue
		}
		one := newLine(p, id, k)
		if _, err := one.door.at(); err != nil {
			one.endLocked()
			return err
		}
		p.lines[id], one.open = one, true
		one.touchLocked()
		go p.hears.Changed(id)
	}
	return nil
}

// Addresses is where a PC is to be found, as it said last.
func (p *Ways) Addresses(pc string) string {
	p.mu.Lock()
	defer p.mu.Unlock()
	all := []string{}
	if one := p.lines[pc]; one != nil {
		all = append(all, one.kept.Addresses...)
	}
	b, _ := json.Marshal(all)
	return string(b)
}

// Key gives the key that a PC is to know this phone by. It is made here, for that PC alone.
func (p *Ways) Key(pc string) (string, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.lines[pc] == nil {
		var s tunnel.Secret
		rand.Read(s[:]) // ends the program where it cannot
		p.lines[pc] = newLine(p, pc, kept{Secret: s.String()})
		if err := p.saveLocked(); err != nil {
			p.lines[pc].endLocked()
			delete(p.lines, pc)
			return "", err
		}
	}
	s, err := tunnel.ParseSecret(p.lines[pc].kept.Secret)
	return s.Key().String(), err
}

// Drop forgets the key to a PC, which has one like it from another device: the next one is new.
func (p *Ways) Drop(pc string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	one := p.lines[pc]
	if one == nil {
		return nil
	}
	delete(p.lines, pc)
	one.endLocked()
	return p.saveLocked()
}

// Keep takes the addresses that a PC told this phone, a JSON list, best first, or none where it has no such way any more.
func (p *Ways) Keep(pc, addresses string) error {
	var all []string
	if err := json.Unmarshal([]byte(addresses), &all); err != nil {
		return err
	}
	p.mu.Lock()
	one := p.lines[pc]
	p.mu.Unlock()
	return p.keep(one, all)
}

// keep is of no use any more once another line stands for that PC.
func (p *Ways) keep(one *line, addresses []string) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	addresses = few(addresses)
	if one == nil || p.lines[one.id] != one || slices.Equal(one.kept.Addresses, addresses) {
		return nil
	}
	one.kept.Addresses = addresses
	one.touchLocked()
	if p.file == "" {
		go p.hears.Changed(one.id)
	}
	return p.saveLocked()
}

// Only ends the lines to all PCs but those that are named, a JSON list, and drops their keys.
func (p *Ways) Only(pcs string) error {
	var stay []string
	if err := json.Unmarshal([]byte(pcs), &stay); err != nil || stay == nil {
		return fmt.Errorf("no list of PCs: %q %w", pcs, err)
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	before := len(p.lines)
	for id, one := range p.lines {
		if !slices.Contains(stay, id) {
			delete(p.lines, id)
			one.endLocked()
		}
	}
	if len(p.lines) == before {
		return nil
	}
	return p.saveLocked()
}

// Doors is where this app listens for its pages now: the ports, with commas between. An iPhone's pages may ask at no other.
func (p *Ways) Doors() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	var all []string
	for _, one := range p.lines {
		for _, d := range []*door{one.door, one.files} {
			d.mu.Lock()
			if d.in != nil && d.port != 0 {
				all = append(all, strconv.Itoa(d.port))
			}
			d.mu.Unlock()
		}
	}
	return strings.Join(all, ",")
}

// Awake says that the app came to the screen or left it.
func (p *Ways) Awake(yes bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if !yes {
		if !p.asleep.IsZero() {
			return
		}
		left := time.Now().Round(0) // by the clock on the wall: the other one stands still while the phone sleeps
		p.asleep = left
		time.AfterFunc(restAfter, func() {
			p.mu.Lock()
			defer p.mu.Unlock()
			if p.asleep.Equal(left) {
				p.rests = true
				for _, one := range p.lines {
					one.touchLocked()
				}
			}
		})
		return
	}
	p.asleep, p.rests = time.Time{}, false
	for id, one := range p.lines {
		one.door.again()
		one.files.again()
		one.touchLocked()
		go p.hears.Changed(id) // the door may stand elsewhere now
	}
}

// Network says that the phone is in another network now, or in one again: what was open there is of no use any more.
func (p *Ways) Network() {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, one := range p.lines {
		one.anewLocked()
	}
}

func (p *Ways) restsLocked() bool {
	return p.rests || !p.asleep.IsZero() && time.Now().Round(0).Sub(p.asleep) >= restAfter
}

func (p *Ways) find(pc string) (*line, error) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if one := p.lines[pc]; one != nil && len(one.kept.Addresses) > 0 {
		return one, nil
	}
	return nil, errors.New("there is no way to this PC")
}

func (p *Ways) saveLocked() error {
	if p.file == "" {
		return nil
	}
	all := map[string]kept{}
	for id, one := range p.lines {
		all[id] = one.kept
	}
	b, err := json.Marshal(all)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(p.file+".new", os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	// a phone whose battery ends now would have lost the way to all PCs
	if err = errors.Join(err, f.Sync(), f.Close()); err != nil {
		return err
	}
	if err = os.Rename(f.Name(), p.file); err != nil {
		return err
	}
	if folder, err := os.Open(filepath.Dir(p.file)); err == nil {
		folder.Sync()
		folder.Close()
	}
	return nil
}
