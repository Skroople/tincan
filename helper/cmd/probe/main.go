// Command probe makes the measurements that come before hosted groups.
package main

import (
	"fmt"
	"os"
)

func main() {
	commands := map[string]func([]string) int{"route": route, "relay": serveRelay, "load": load}
	if len(os.Args) > 1 {
		if run := commands[os.Args[1]]; run != nil {
			os.Exit(run(os.Args[2:]))
		}
	}
	fmt.Println("usage: probe route --a <address> --b <address> [--tries 10] [--hold 60s]")
	fmt.Println("       probe relay [--port 8899]")
	fmt.Println("       probe load [--url http://127.0.0.1:8899] [--viewers 5] [--seconds 60] [--full]")
	os.Exit(1)
}
