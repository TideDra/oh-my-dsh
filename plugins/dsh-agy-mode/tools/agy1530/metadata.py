"""Read the Go PC tables in the pinned Linux x64 Antigravity builds.
The ELF is read as data. No native execution, network access or profile IO.
"""
from array import array
from bisect import bisect_right
from hashlib import sha256
from mmap import mmap, ACCESS_READ
from struct import Struct, unpack_from

from elftools.elf.elffile import ELFFile

BUILDS = {
    'e7d3e36a732ab4feca4021f6443ed154999314ae6674a250c7fee2c8acb05aec': '1.5.31',
    '54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78': '1.5.30',
    'e3750a6a1ff2fe9270e1ba85fecb3299e425aea6c372b8cc3ae4781803c83d82': '1.5.26',
}

ONE = 'google3/third_party/oneharness/internal/'
JET = 'google3/third_party/jetski/'


def require(condition, message):
    if not condition:
        raise ValueError(message)


class AgY:
    """The Go 1.20+ runtime PC header is embedded in .lrodata here.

    The textStart words on disk are zero in these PIEs. Resolve moduledata
    pointers from R_X86_64_RELATIVE, checking both header and module minpc.
    _func, cutab and PC-delta layout follow runtime/symtab.go, runtime2.go
    and debug/gosym/pclntab.go. Function ends below include linker padding.
    """

    def __init__(self, path):
        with open(path, 'rb') as fp:
            self.raw = mmap(fp.fileno(), 0, access=ACCESS_READ)
        data = self.raw
        self.sha = sha256(data).hexdigest()
        self.version = BUILDS.get(self.sha)
        require(self.version, 'Use the verified agy 1.5.30, 1.5.31 or 1.5.26 linux-x64 executable')
        elf = ELFFile(data)
        self.segments = [(s['p_vaddr'], s['p_vaddr'] + s['p_filesz'], s['p_offset'])
                         for s in elf.iter_segments() if s['p_type'] == 'PT_LOAD']
        mod = elf.get_section_by_name('.go.module')['sh_addr']
        rela = elf.get_section_by_name('.rela.dyn')
        record = Struct('<QQq')
        start = rela['sh_offset']
        pointers = {}
        self.reladdr, self.relval = array("Q"), array("Q")
        for pos in range(start, start + rela['sh_size'], record.size):
            addr, info, value = record.unpack_from(data, pos)
            if info == 8:
                self.reladdr.append(addr)
                self.relval.append(value)
            if mod <= addr < mod + 0x180 and info == 8:
                pointers[addr - mod] = value
        require(all(a < b for a, b in zip(self.reladdr, self.reladdr[1:])), 'unsorted relative relocations')
        self.types = pointers[0x128]
        self.header = pointers[0]
        pc = self.offset(self.header)
        require(data[pc:pc+8] == bytes.fromhex('f1ffffff00000108'), 'unexpected Go header')
        self.count, self.files, _, names, cu, files, pctab, funcs = unpack_from('<8Q', data, pc+8)
        for disp, off in [(8, names), (32, cu), (56, files), (80, pctab), (104, funcs), (128, funcs)]:
            require(self.header + off == pointers[disp], 'module/table disagreement')
        self.text = pointers[0xb0]
        self.etext = pointers[0xb8]
        require(self.text == pointers[0xa0], 'unexpected first PC')
        self.funcnames, self.cut, self.filetab, self.pct, self.ft = (
            pc + off for off in [names, cu, files, pctab, funcs])
        build = elf.get_section_by_name('.go.buildinfo').data()
        self.compiler = build[33:33+build[32]].decode().split(' ')[0]
        self.entries = array('Q')
        self.names = []
        self.desc = array('I')
        self.lookup = {}
        for i in range(self.count):
            entry, off = unpack_from('<II', data, self.ft+8*i)
            at = self.ft + off
            offset, nameoff = unpack_from('<Ii', data, at)
            require(entry == offset and 0 <= nameoff < cu - names, 'bad function record')
            name = self.cstring(self.funcnames + nameoff)
            self.lookup[name] = i
            self.entries.append(self.text + entry)
            self.desc.append(at)
            self.names.append(name)
        self.entries.append(self.text + unpack_from('<I', data, self.ft + 8*self.count)[0])
        require(self.entries[-1] == pointers[0xa8] and pointers[0xa8] <= self.etext, 'unexpected Go text end')
        require(all(a < b for a, b in zip(self.entries, self.entries[1:])), 'unordered function PCs')

    def offset(self, address):
        for va, end, offset in self.segments:
            if va <= address < end:
                return address - va + offset
        raise ValueError('address outside loadable data')

    def cstring(self, start):
        end = self.raw.find(b'\0', start)
        require(end >= 0, 'unterminated string')
        return self.raw[start:end].decode('utf-8', 'replace')

    def text_bytes(self, i):
        start = self.offset(self.entries[i])
        return self.raw[start:start + self.entries[i+1] - self.entries[i]]

    def locate(self, pc):
        if self.text <= pc < self.entries[-1]:
            return bisect_right(self.entries, pc) - 1
        return None

    def varint(self, p):
        value = 0
        for shift in range(0, 35, 7):
            b = self.raw[p]
            p += 1
            value |= (b & 127) << shift
            if b < 128:
                return value, p
        raise ValueError('bad PC varint')

    def ranges(self, i, off):
        if not off:
            return
        p = self.pct + off
        pc, value = self.entries[i], -1
        while pc < self.entries[i+1]:
            change, p = self.varint(p)
            if change == 0 and pc != self.entries[i]:
                return
            value += (change >> 1) ^ -(change & 1)
            size, p = self.varint(p)
            yield pc, pc + size, value
            pc += size

    def line_map(self, i):
        _, _, _, _, _, pcfile, pcline, _, cu, _ = unpack_from('<10I', self.raw, self.desc[i])
        files = list(self.ranges(i, pcfile))
        source = {}
        k = 0
        for start, end, line in self.ranges(i, pcline):
            while k < len(files) and files[k][1] <= start:
                k += 1
            j = k
            while j < len(files) and files[j][0] < end:
                fstart, fend, fn = files[j]
                if fn >= 0:
                    if fn not in source:
                        path = unpack_from('<I', self.raw, self.cut + (cu + fn) * 4)[0]
                        source[fn] = self.cstring(self.filetab + path)
                    yield max(start, fstart), min(end, fend), source[fn], line
                j += 1

    def source(self, i):
        start = unpack_from('<i', self.raw, self.desc[i] + 36)[0]
        first = next(self.line_map(i), (None, None, '', -1))
        return first[2], start


    def ptr(self, va):
        j = bisect_right(self.reladdr, va) - 1
        return self.relval[j] if j >= 0 and self.reladdr[j] == va else None

    def name_at(self, va):
        start = self.offset(va)
        size, pos = self.varint(start + 1)
        require(0 < size < 4096, 'invalid runtime name')
        return self.raw[pos:pos+size].decode()

    def type_name(self, va):
        pos = self.offset(va)
        name = self.name_at(self.types + unpack_from('<i', self.raw, pos+40)[0])
        return name[1:] if self.raw[pos+20] & 2 else name

    def fields(self, va):
        pos = self.offset(va)
        require(self.raw[pos+23] & 31 == 25, 'Go descriptor is not a struct')
        count = unpack_from('<Q', self.raw, pos+64)[0]
        require(count < 10000, 'field count')
        block = self.ptr(va + 56)
        fields = {}
        for k in range(count):
            entry = block + k*24
            name = self.name_at(self.ptr(entry))
            field_type = self.ptr(entry + 8)
            offset = unpack_from('<Q', self.raw, self.offset(entry+16))[0]
            fields[name] = (offset, self.type_name(field_type), field_type)
        return fields

    def tagged_fields(self, va):
        """Read the name/tag bitfields in internal/abi.Name. Embedded
        structs contribute fields directly to their enclosing JSON object.
        """
        block = self.ptr(va + 56)
        for index, (name, (offset, typ, addr)) in enumerate(self.fields(va).items()):
            ptr = self.ptr(block + 24*index)
            start = self.offset(ptr)
            flags = self.raw[start]
            size, pos = self.varint(start + 1)
            tag = ''
            if flags & 2:
                length, tag_pos = self.varint(pos + size)
                tag = self.raw[tag_pos:tag_pos+length].decode()
            if flags & 8 and not tag:
                yield from self.tagged_fields(addr)
            else:
                yield name, typ, addr, tag
