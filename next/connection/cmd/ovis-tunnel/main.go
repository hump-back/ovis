// Ovis starts this program so that phones reach the PC from anywhere, and it other PCs (see package pc). Nobody needs to start it.
package main

import (
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"syscall"

	"ovis.sh/connection/pc"
	"ovis.sh/connection/phone"
)

func main() {
	if len(os.Args) != 2 || os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "usage: ovis-tunnel serve")
		os.Exit(2)
	}
	log.SetFlags(0)
	// a signal, which often goes to Ovis and this program alike, is as the end of what Ovis says: the phones hear of it
	in, hears := io.Pipe()
	go func() { io.Copy(hears, os.Stdin); hears.Close() }()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM, syscall.SIGHUP)
	go func() { <-signals; hears.Close() }()
	if err := pc.Run(in, os.Stdout, reaches); err != nil {
		log.Fatal(err)
	}
}

func reaches(changed func(pc string)) pc.Reaches { return phone.Held(changed) }
