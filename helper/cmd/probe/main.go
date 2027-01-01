// Command probe makes the measurements that come before hosted groups.
package main

import (
	"fmt"
	"os"
)

func main() {
	commands := map[string]func([]string) int{"route": route}
	if len(os.Args) > 1 {
		if run := commands[os.Args[1]]; run != nil {
			os.Exit(run(os.Args[2:]))
		}
	}
	fmt.Println("usage: probe route --a <address> --b <address> [--tries 10] [--hold 60s]")
	os.Exit(1)
}
