// Command probe measures whether two networks can connect directly.
package main

import (
	"fmt"
	"os"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "route" {
		os.Exit(route(os.Args[2:]))
	}
	fmt.Println("usage: probe route --a <address> --b <address> [--tries 10] [--hold 60s]")
	os.Exit(1)
}
