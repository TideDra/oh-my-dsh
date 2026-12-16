// Cross-check PC and source positions with Go's reference implementation.
// This checks only the pinned 1.5.30 executable. It never runs the CLI.
package main

import (
	"crypto/sha256"
	"debug/elf"
	"debug/gosym"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

const expected = "54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78"

type function struct {
	Name   string
	PC     string
	End    string `json:"end_exclusive"`
	Source string
	Hash   string `json:"byte_sha256"`
}

type evidence struct {
	Functions map[int]function
	Sites     [][]any `json:"branch_sites"`
	Calls     [][]any `json:"calls_from_to_sites"`
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func addr(s string) uint64 {
	a, err := strconv.ParseUint(s, 0, 64)
	check(err)
	return a
}
func main() {
	if len(os.Args) != 3 {
		panic("provide agy 1.5.30 and the generated JSON evidence path")
	}
	raw, err := os.Open(os.Args[1])
	check(err)
	defer raw.Close()
	h := sha256.New()
	_, err = io.Copy(h, raw)
	check(err)
	if fmt.Sprintf("%x", h.Sum(nil)) != expected {
		panic("wrong AGY build")
	}
	bin, err := elf.NewFile(raw)
	check(err)
	meta, err := bin.Section(".lrodata").Data()
	check(err)
	// Go starts 128 bytes into .text in this build. The Go linker puts
	// zero in pcHeader.textStart for this relocatable image.
	line := gosym.NewLineTable(meta, bin.Section(".text").Addr+128)
	table, err := gosym.NewTable(nil, line)
	check(err)
	if len(table.Funcs) != 249145 {
		panic("unexpected PC table size")
	}
	content, err := os.ReadFile(os.Args[2])
	check(err)
	var checked evidence
	check(json.Unmarshal(content, &checked))
	if len(checked.Functions) == 0 || len(checked.Sites) == 0 || len(checked.Calls) == 0 {
		panic("empty evidence")
	}
	text := bin.Section(".text")
	for i, row := range checked.Functions {
		f := table.Funcs[i]
		name := strings.TrimPrefix(f.Name, "google3/third_party/oneharness/internal/")
		name = strings.TrimPrefix(name, "google3/third_party/jetski/")
		if name != row.Name || f.Entry != addr(row.PC) || f.End != addr(row.End) {
			panic(fmt.Sprint("function mismatch ", i))
		}
		body := make([]byte, f.End-f.Entry)
		_, err = text.ReadAt(body, int64(f.Entry-text.Addr))
		check(err)
		if fmt.Sprintf("%x", sha256.Sum256(body)) != row.Hash {
			panic(fmt.Sprint("byte range mismatch ", i))
		}
		file, _, _ := table.PCToLine(f.Entry)
		if !strings.HasPrefix(row.Source, file+":") {
			panic(fmt.Sprint("file mismatch ", i))
		}
	}
	for _, p := range checked.Sites {
		file, n, fn := table.PCToLine(addr(p[1].(string)))
		if fn != &table.Funcs[int(p[0].(float64))] || fmt.Sprintf("%s:%d", filepath.Base(file), n) != p[2].(string) {
			panic(fmt.Sprint("line map mismatch ", p[1]))
		}
	}
	calls := 0
	for _, edge := range checked.Calls {
		from, to := int(edge[0].(float64)), int(edge[1].(float64))
		for _, source := range edge[2].([]any) {
			pc := addr(source.(string))
			var instr [5]byte
			_, err = text.ReadAt(instr[:], int64(pc-text.Addr))
			check(err)
			delta := int32(bin.ByteOrder.Uint32(instr[1:]))
			dest := uint64(int64(pc) + 5 + int64(delta))
			if instr[0] != 0xe8 || table.PCToFunc(pc) != &table.Funcs[from] || dest != table.Funcs[to].Entry {
				panic(fmt.Sprint("direct call mismatch ", source))
			}
			calls++
		}
	}
	fmt.Printf("debug/gosym verified %d functions, %d file/line sites, %d direct calls across %d edges\n",
		len(checked.Functions), len(checked.Sites), calls, len(checked.Calls))
}
