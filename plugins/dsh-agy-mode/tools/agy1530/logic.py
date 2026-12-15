"""Evaluate bounded decision paths in the verified (Linux x64) AGY 1.5.30.

The input is read-only. Only the named Go functions below are decoded. For
branch tests use private CPU state, synthetic Go values and relocated switch
tables, stopping before calls, allocations and returns. Only a comparison of
two bounded strings is modelled for runtime.memequal. These tests say nothing
about code after a stop point or which options the CLI enables by default.
"""
import argparse
from collections import Counter
from functools import cache
from pathlib import Path
from struct import pack, unpack_from
import json

from unicorn import Uc, UC_ARCH_X86, UC_MODE_64, UC_HOOK_CODE, UC_PROT_READ, UC_PROT_WRITE, UC_PROT_EXEC
from unicorn import x86_const as x86

from contracts import source_position
from decode import CS, decode, short, slot
from metadata import AgY, require

# Go ABIInternal, with no runtime, file access or system calls inside these paths.
STACK, VALUES = 0x50008000, 0x50010000
MACHINE, STATE, STREAM, STRING = (VALUES + off for off in (0, 0x100, 0x300, 0x800))
REGS = {reg: getattr(x86, 'UC_X86_REG_' + reg.upper()) for reg in
        'rax rbx rcx rdx rdi rsi rsp rbp r8 r9 r10 r11 r12 r13 r14 r15 rip'.split()}

# (function index, RIP-relative LEA, number of 64-bit relative relocations).
SWITCHES = {
    100906: (0xaef5c1e, 16),  # machine_step.go:37, core.Effect dynamic type
    100952: (0xaefd9aa, 9),   # run.go:262, core.ModelStopReason
    107359: (0xb0f23cc, 16),  # cortex_model.go:151, protocol stop -> core stop
    217345: (0xd589d21, 26),  # response.go:111, string length -> comparisons
}

# The selected function boundaries also bound the control-flow census.
SELECTED = (
    43186, 43187, 43191, 43192, 43193, 43194, 99822, 99848, 99849,
    100870, 100875, 100876, 100877, 100883, 100884, 100886, 100887, 100888,
    100895, 100896, 100897, 100898, 100899, 100900, 100906, 100907, 100913,
    100915, 100917, 100918, 100952, 100974, 100975, 100976, 100977, 100978,
    100979, 100981, 100982, 100984, 100987, 100988, 100990, 100994, 100995, 100996,
    100997, 101003, 101008, 101009, 101010, 101034, 101040, 101041, 101042,
    107264, 107265, 107276, 107277, 107278, 107282, 107329, 107330, 107343, 107344,
    107346, 107348, 107359, 107379, 107380,
    107400, 107401, 151402, 151412, 151413, 151426, 151427, 151430, 151431,
    151457, 151458, 151459, 151464, 151465, 151468, 151469, 151470, 151694, 151835,
    151838, 151850, 156463, 156465, 156539, 156540, 156541, 156542, 157818, 217342, 217345,
)

# Explicit inputs for the length switch in response.go. Include non-matches
# of known lengths and a fall-through longer than the largest switch key.
FINISH_REASONS = (
    '', 'FINISH_REASON_UNSPECIFIED', 'STOP', 'MISSING_THOUGHT_SIGNATURE',
    'MAX_TOKENS', 'CONTINUATION', 'SAFETY', 'RECITATION', 'BLOCKLIST',
    'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY', 'IMAGE_OTHER', 'IMAGE_RECITATION',
    'IMAGE_PROHIBITED_CONTENT', 'ESCALATION', 'MODEL_ARMOR', 'PUP_LIMITED_DISABLED',
    'MALFORMED_FUNCTION_CALL', 'UNEXPECTED_TOOL_CALL', 'LANGUAGE', 'MALFORMED_RESPONSE',
    'TOO_MANY_TOOL_CALLS', 'OTHER', 'NOPE', 'X' * 26,
)


def enum_values(g, name):
    """Decode successive EnumValueDescriptorProto entries in the embedded file descriptor."""
    tag = bytes([10, len(name)]) + name.encode()
    start = g.raw.find(tag + b'\x12', 0)
    require(start >= 0, name + ' missing')
    pos = start + len(tag)
    values = {}
    while g.raw[pos] == 0x12:
        size, item = g.varint(pos + 1)
        pos = item + size
        require(g.raw[item] == 10, name + ' missing value name')
        length, text = g.varint(item + 1)
        require(g.raw[text + length] == 16, name + ' missing number')
        number, end = g.varint(text + length + 1)
        require(end <= pos, name + ' truncated value')
        values[g.raw[text:text+length].decode()] = number
    return values


def word(value):
    return pack('<Q', value & ((1 << 64) - 1))


class Decisions:
    def __init__(self, g):
        require(g.version == '1.5.30', 'logic evidence requires the verified agy 1.5.30')
        self.g = g
        self.traces = Counter()
        self.edges = {}
        self.boundaries = Counter()

    @cache
    def insns(self, i):
        require(i in SELECTED, 'unreviewed function')
        return {pc: (size, op, arg) for pc, size, op, arg in decode(self.g, i)}

    def reference(self, i, pc):
        size, op, arg = self.insns(i)[pc]
        require(op == 'lea', f'expected address reference at {pc:#x}')
        addr = slot(pc, size, arg)
        require(addr is not None, 'missing RIP reference')
        return addr

    @cache
    def switch(self, i):
        pc, count = SWITCHES[i]
        addr = self.reference(i, pc)
        targets = [self.g.ptr(addr + n * 8) for n in range(count)]
        require(all(p in self.insns(i) for p in targets), 'invalid switch targets')
        return addr, targets

    def data(self, addr, n):
        require(0 < n <= 1024, 'unexpected data length')
        pos = self.g.offset(addr)
        return self.g.raw[pos:pos+n]

    def branch(self, i, start, exits, *, mem=None, **regs):
        """Run one fixed decision region. Stop before every effect or unmodelled call."""
        code = self.insns(i)
        require(start in code and set(exits) <= code.keys(), f'unaligned boundary in {i}')
        uc = Uc(UC_ARCH_X86, UC_MODE_64)
        base = self.g.entries[i] & ~4095
        end = (self.g.entries[i+1] + 4095) & ~4095
        uc.mem_map(base, end - base, UC_PROT_READ | UC_PROT_EXEC)
        uc.mem_write(self.g.entries[i], self.g.text_bytes(i))
        uc.mem_map(STACK - 0x8000, 0x20000, UC_PROT_READ | UC_PROT_WRITE)
        uc.mem_map(0x1503a000, 4096, UC_PROT_READ)  # Go GC idle in these synthetic tests
        if i in SWITCHES:
            table, targets = self.switch(i)
            uc.mem_map(table & ~4095, ((table + len(targets)*8 + 4095) & ~4095) - (table & ~4095),
                       UC_PROT_READ)
            uc.mem_write(table, b''.join(map(word, targets)))
        if i == 100906:
            # The dynamic type hash is a uint32 in the Go itab, not its address.
            uc.mem_map(0x10fb4000, 4096, UC_PROT_READ)
            uc.mem_write(0x10fb4b00, self.data(0x10fb4b00, 0x200))
        for at, value in (mem or {}).items():
            uc.mem_write(at, word(value) if isinstance(value, int) else value)
        for reg, value in {'rsp': STACK, 'r14': VALUES + 0xf00, **regs}.items():
            uc.reg_write(REGS[reg], value)

        def read(reg):
            return uc.reg_read(REGS[reg])

        trace = []

        def step(cpu, pc, size, _):
            require(pc in code, f'left approved function {i} at {pc:#x}')
            trace.append(pc)
            if pc in exits:
                cpu.emu_stop()
                return
            _, op, arg = code[pc]
            if op == 'call':
                require(arg.startswith('0x') and self.g.names[self.g.locate(int(arg, 16))] == 'runtime.memequal',
                        f'unmodelled call at {pc:#x}')
                n = read('rcx')
                require(n <= 256, 'unexpected comparison length')
                left = bytes(cpu.mem_read(read('rax'), n)) if n else b''
                right = (bytes(cpu.mem_read(read('rbx'), n)) if i in (107380, 107330) else
                         self.data(read('rbx'), n)) if n else b''
                cpu.reg_write(REGS['rax'], int(left == right))
                cpu.reg_write(REGS['rip'], pc + size)
            require(op not in ('ret', 'syscall', 'int', 'int3'), f'left region at {pc:#x}')

        hook = uc.hook_add(UC_HOOK_CODE, step)
        try:
            uc.emu_start(start, end, count=800)
        finally:
            uc.hook_del(hook)
        require(trace and trace[-1] in exits, 'decision did not reach a checked boundary')
        self.traces[i] += 1
        self.boundaries[(i, start, trace[-1])] += 1
        self.edges.setdefault(i, set()).update(zip(trace, trace[1:]))
        return exits[trace[-1]], read, uc

    def protocol(self):
        converted = {}
        for reason in FINISH_REASONS:
            _, read, _ = self.branch(217345, 0xd589d07, {0xd58a4e8: 'store-or-skip'},
                                     r11=STREAM, mem={STREAM + 0x28: STRING, STREAM + 0x30: len(reason),
                                                     STRING: reason.encode() + b'\0'})
            proto = read('rdi')
            _, mapped, _ = self.branch(107359, 0xb0f23bc, {0xb0f2418: 'mapped'},
                                       rax=STREAM, mem={STREAM + 0x8c: proto})
            converted[reason] = [proto, mapped('rbx')]
        return converted


    def advance(self):
        result = {}
        for active, phase in [(False, s) for s in ('PRE_INVOCATION', 'GENERATE', 'TOOL_DISPATCH',
                                                  'POST_INVOCATION', 'STOP_HOOKS', 'DONE', 'UNDEFINED')] + [(True, 'GENERATE')]:
            exits = {0xaeef074: 'preHooks', 0xaeeefb2: 'generate', 0xaeef032: 'dispatch',
                     0xaeef0c1: 'postHooks', 0xaeeeff2: 'stopHooks', 0xaeeeee6: 'done',
                     0xaeef0c8: 'error', 0xaeef150: 'resumeActive'}
            what, _, _ = self.branch(100875, 0xaeeee9e, exits, rdi=MACHINE, mem={
                MACHINE + 0x20: STATE, MACHINE + 0x30: int(active),
                STATE: STRING, STATE + 8: len(phase), STRING: phase.encode()})
            result[phase if not active else 'active+GENERATE'] = what
        return result

    def step(self):
        actions = {}
        exits = {0xaef5c38: 'generate', 0xaef5ca9: 'hook', 0xaef5cf5: 'wait',
                 0xaef5d9c: 'done', 0xaef5dd1: 'continue', 0xaef5df1: 'dispatch',
                 0xaef5e38: 'pause', 0xaef5e6a: 'error'}
        for addr in range(0x10fb4b18, 0x10fb4c58, 32):
            if self.g.type_name(self.g.ptr(addr)) != 'core.Effect':
                continue
            concrete = self.g.ptr(addr + 8)
            name = self.g.type_name(concrete)
            require(self.data(addr + 16, 4) == self.data(concrete + 16, 4), 'itab hash mismatch')
            action, _, _ = self.branch(100906, 0xaef5c09, exits, rax=addr)
            actions[name] = action
        return actions

    def hooks(self, reasons):
        rows = {}
        for hook in ('pre_invocation', 'post_invocation'):
            rows[hook] = {}
            for reason, n in reasons.items():
                # Start with a nonempty budget to distinguish reset from preserved state.
                # Stop before the CHAINED result is allocated or toStopHooks is invoked.
                exits = {0xaef4ebf: 'phase', 0xaef51e5: 'phase', 0xaef4c89: 'pause',
                         0xaef4f96: 'pause', 0xaef4eba: 'toStopHooks', 0xaef51e0: 'toStopHooks'}
                action, read, uc = self.branch(100900, 0xaef4bc0, exits, rax=MACHINE,
                                               rbx=STRING, rcx=len(hook), rdi=n, mem={
                    STRING: hook.encode(), MACHINE + 0x20: STATE, STATE + 0x18: 4,
                    STATE + 0x20: 4, STATE + 0x38: 3, STATE + 0x40: 7, STATE + 0x48: 11})
                ptr, size, _, inv, total, _, _, retry, wait, tool = unpack_from('<9Qq', uc.mem_read(STATE, 80))
                phase = self.data(ptr, size).decode() if size else None
                if action == 'toStopHooks':
                    require(read('rbx') == n, 'termination reason did not reach toStopHooks')
                rows[hook][reason] = [action, phase, inv, total, retry, wait, tool]
        return rows

    def output(self):
        rows = {}
        boundaries = {
            0xaefda4f: 'accept', 0xaefda5b: 'cancel', 0xaefd9ce: 'parse-failure',
            0xaefdc1a: 'retry-silent', 0xaefdc2f: 'retry-feedback', 0xaefdce4: 'exhausted',
            0xaefdad8: 'stream-error', 0xaefdd8f: 'unknown-enum',
        }
        for code in range(10):
            cases = []
            for used in (0, 1, 2, 3, 4, 5):
                # MaxRetries=4. No StopMessage. This region stops before fmt.Sprintf.
                action, read, _ = self.branch(100952, 0xaefd99a, boundaries, rax=STREAM, rbx=used,
                                              rcx=4, mem={STREAM + 0x20: code})
                if action == 'retry-feedback':
                    cases.append(action + '-' + str(read('rcx')))
                else:
                    cases.append(action)
            rows[str(code)] = cases
        parse = {}
        for code in (0, 1):
            parse[str(code)] = [self.branch(100952, 0xaefd99a, boundaries, rax=STREAM, rcx=4,
                                           rdi=flag, mem={STREAM + 0x20: code, STREAM + 0x28: 1})[0]
                                for flag in (0, 1)]
        labels = {}
        table = self.reference(100978, 0xaf05b97)
        for n in range(6):
            at = table + n*16
            size = unpack_from('<Q', self.data(at+8, 8))[0]
            labels[str(n + 3)] = self.data(self.g.ptr(at), size).decode()

        # Follow resolveModelOutput's return values to the state update,
        # independently of any feedback formatting and I/O.
        transitions = {}
        for name, retry, length, err in [('normal', 0, 0, 0), ('quiet', 1, 0, 0),
                                         ('nudge', 1, 10, 0), ('error', 0, 0, 1)]:
            action, _, uc = self.branch(100876, 0xaeef2e0, {
                0xaeef37e: 'retry', 0xaeef3b3: 'post', 0xaeef343: 'appendErrorStep',
                0xaeef3d2: 'wrapGenerateAndExecuteError'}, rax=retry, rcx=length, rdi=err,
                mem={STACK + 0x138: MACHINE, MACHINE + 0x20: STATE, MACHINE + 8: STREAM,
                     STATE + 0x38: 2, STATE + 0x18: 3})
            ptr, size = unpack_from('<QQ', uc.mem_read(STATE, 16))
            transitions[name] = [action, self.data(ptr, size).decode() if size else None,
                                 unpack_from('<Q', uc.mem_read(STATE + 0x38, 8))[0]]
        return {'used_0_through_5': rows, 'parse_error_fail_off_on': parse, 'planner_errors': labels,
                'before_side_effects': transitions}

    def tools(self, statuses):
        out = {}
        for name, code in statuses.items():
            result, _, _ = self.branch(100990, 0xaf079e7, {
                0xaf07ad4: 'dispatch', 0xaf079b1: 'skip', 0xaf07a26: 'status-error',
                0xaf07adf: 'type-error'}, rax=STREAM, mem={STREAM + 8: pack('<II', 132, code)})
            out[name] = result

        # Run the actual terminal-check loop across a synthetic slice of
        # steps, using FINISH as the configured terminal type.
        def terminal(items):
            arr, targets = VALUES + 0x600, VALUES + 0x700
            mem = {STACK + 0x48: 1, STACK + 0x58: targets, targets: 2}
            for j, (kind, status) in enumerate(items):
                ptr = STREAM + j*0x20
                mem[arr + j*8] = ptr
                mem[ptr+8] = pack('<II', kind, status)
            return self.branch(151430, 0xbeca465, {0xbeca4cc: 'continue', 0xbeca4d4: 'terminal'},
                               rax=arr, rbx=len(items), mem=mem)[0]

        by_status = {name: terminal([(2, n)]) for name, n in statuses.items()}
        batches = {'done_then_invalid': terminal([(2, 3), (2, 4)]),
                   'invalid_then_done': terminal([(2, 4), (2, 3)]),
                   'invalid_then_other': terminal([(2, 4), (132, 3)]),
                   'other_then_done_then_other': terminal([(132, 3), (2, 3), (132, 3)])}
        transitions = {}
        for idx in (-1, 0, 2):
            first, _, uc = self.branch(100887, 0xaef1d0c, {0xaef1d45: 'dispatch', 0xaef1d57: 'resolve'},
                                       rax=MACHINE, rsi=STREAM, mem={MACHINE + 0x20: STATE, STREAM + 0x10: idx})
            after, _, next_uc = self.branch(100918, 0xaef94e2, {0xaef9517: 'dispatch', 0xaef952a: 'resolve'},
                                            rax=idx & (2**64-1), rdx=MACHINE, mem={MACHINE + 0x20: STATE})
            for cpu in (uc, next_uc):
                require(unpack_from('<q', cpu.mem_read(STATE + 0x48, 8))[0] == idx, 'pending index write')
            transitions[str(idx)] = [first, after]
        return {'resolve_next_generic': out, 'terminal_finish': by_status, 'batches': batches,
                'index_after_model_and_tool': transitions}


    def continuation(self):
        checks = {}
        for name, kind, src, call in (
                ('model_tool', 132, 2, 1), ('model_suggestions', 27, 2, 1),
                ('model_text', 15, 2, 0), ('external_call', 132, 5, 1)):
            checks[name] = self.branch(151427, 0xbec9b16, {0xbec9b7a: 'skip', 0xbec9b82: 'scan'},
                                       rax=VALUES, rbx=1, mem={VALUES: STREAM, STREAM + 8: kind,
                                       STREAM + 0x10: STATE, STATE + 0x40: src, STATE + 0x48: call})[0]
        for count in (0, 1, 2, 3, 4):
            checks[f'forced_{count}_limit_3'] = self.branch(151427, 0xbec9e9e, {
                0xbec9eb7: 'remind', 0xbec9f5d: 'limit'}, rdx=3, mem={STACK+0x58: count})[0]
        for limit, count in ((0, 957), (1, 0), (3, 1), (3, 2), (3, 3)):
            action, _, cpu = self.branch(151426, 0xbec951a, {0xbec9543: 'limit', 0xbec956c: 'retry'},
                                         mem={STACK+0x88: VALUES, STACK+0x30: limit, VALUES: count})
            updated = unpack_from('<Q', cpu.mem_read(VALUES, 8))[0]
            checks[f'empty_{count}_limit_{limit}'] = [action, updated]
        # The name, successful status, and generic type must all match in
        # runworkflow.finishResult's backwards scan.
        for kind, status, name in ((132, 3, 'finish'), (132, 4, 'finish'), (132, 7, 'finish'),
                                   (132, 3, 'FINISH'), (132, 3, 'other'), (2, 3, 'finish')):
            checks[f'result_{kind}_{status}_{name}'] = self.branch(156465, 0xc16ea39, {
                0xc16ea02: 'older', 0xc16ea89: 'decode'}, rax=STREAM, mem={
                    STREAM: pack('<II', kind, status), STREAM+16: STATE, STATE+0x48: MACHINE,
                    MACHINE+0x18: STRING, MACHINE+0x20: len(name), STRING: name.encode()})[0]
        return checks

    def dispatch(self, statuses):
        rows = {}
        for name, n in statuses.items():
            _, read, _ = self.branch(100977, 0xaf04c91, {0xaf04c97: 'flush-flag'}, rax=n)
            routed, _, _ = self.branch(100977, 0xaf05111, {0xaf05117: 'build-tools', 0xaf0512f: 'skip-tools'},
                                       rdx=STREAM, mem={STREAM+12: n})
            sibling, _, _ = self.branch(100917, 0xaef9147, {0xaef931c: 'stop', 0xaef915d: 'lookup'},
                                        rax=STREAM, mem={STREAM: pack('<II', 132, n)})
            rows[name] = [bool(read('rbx') & 1), routed, sibling]
        caps = {}
        for limit in (0, 1, 2, 10):
            caps[str(limit)] = self.branch(100915, 0xaef8693, {0xaef86e5: 'single', 0xaef86a6: 'check-tool'},
                                           rdx=MACHINE, mem={MACHINE+8: STATE, STATE+0x58: STREAM,
                                                            STREAM+0x58: limit})[0]
        flags = [self.branch(100915, 0xaef88a2, {0xaef88a6: 'single', 0xaef88b5: 'siblings'},
                             rcx=flag)[0] for flag in (0, 1)]
        validation = [self.branch(100977, 0xaf0520e, {0xaf05213: 'invalid', 0xaf05262: 'pending'},
                                  rcx=err)[0] for err in (0, 1)]
        cap = {str(n): self.branch(101041, 0xaf0f7c5, {0xaf0f852: 'join', 0xaf0f7cf: 'truncate'},
                                   rbx=n)[0] for n in (1, 9, 10, 11, 15)}
        names = [self.branch(101034, 0xaf0f1b2, {0xaf0f241: 'unknown', 0xaf0f1ba: 'validate'},
                             rbx=found)[0] for found in (0, 1)]
        checked = [self.branch(101034, 0xaf0f220, {0xaf0f225: 'reject', 0xaf0f231: 'return-tool'},
                               rax=err)[0] for err in (0, 1)]
        return {'lookup_false_true': names, 'schema_error_false_true': checked,
                'status': rows, 'parallel_caps': caps, 'can_run_concurrently_false_true': flags,
                'validation_error_false_true': validation, 'violation_limit': cap}

    def history(self):
        chat = self.reference(107278, 0xb0e091d)
        require(self.g.type_name(chat) == 'chat_go_proto.ChatMessagePrompt', 'unexpected history type')
        fields = self.g.fields(chat)
        for k, v in {'Source': 0x18, 'Steps': 0x20, 'Prompt': 0x38, 'PromptStruct': 0x48,
                     'ToolCalls': 0x58, 'Media': 0xa8, 'StepIdx': 0x120}.items():
            require(fields[k][0] == v, 'ChatMessagePrompt field ' + k)
        prefix = self.data(self.reference(107278, 0xb0e093d), 8).decode()
        tool = self.reference(107278, 0xb0e09ff)
        fn = self.reference(107278, 0xb0e0a2e)
        calls = {}
        for name, n, direct, steps, ftype in (
                ('empty', 0, 0, 0, 0), ('text', 1, 0, 0, 0), ('tool_calls', 1, 1, 0, 0),
                ('function_step', 1, 0, 1, fn), ('other_step', 1, 0, 1, 0)):
            calls[name] = self.branch(107278, 0xb0e08d7, {
                0xb0e091b: 'keep', 0xb0e0a56: 'keep', 0xb0e091d: 'prefix'}, rax=MACHINE, rbx=n,
                mem={MACHINE: STATE, STATE+0x60: direct, STATE+0x20: STREAM, STATE+0x28: steps,
                     STREAM: STREAM+8, STREAM+24: tool, STREAM+32: STRING, STRING: STRING+8,
                     STRING+24: ftype})[0]

        eligible, merge = {}, {}
        for src, has_calls in ((1, 0), (6, 0), (1, 1), (2, 0), (4, 0)):
            eligible[f'{src}_{has_calls}'] = self.branch(107277, 0xb0e0200, {
                0xb0e0269: 'separate', 0xb0e0331: 'check-step'}, r11=STREAM,
                mem={STREAM + 0x18: src, STREAM + 0x60: has_calls})[0]
        for name, flag, kind, count, src, structured in (
                ('adjacent', 0, 101, 1, 4, 0), ('option', 1, 101, 1, 4, 0),
                ('user_input', 0, 14, 1, 4, 0), ('first', 0, 101, 0, 4, 0),
                ('after_model', 0, 101, 1, 2, 0), ('structured_prompt', 0, 101, 1, 4, 1)):
            merge[name] = self.branch(107277, 0xb0e036b, {
                0xb0e0797: 'separate', 0xb0e0787: 'separate', 0xb0e077d: 'separate',
                0xb0e03e9: 'merge'}, rax=STATE, mem={
                STACK+0x1b9: flag, STATE: kind, STACK+0xf0: count, STACK+0x128: MACHINE, MACHINE: STREAM,
                STREAM+0x18: src, STREAM+0x48: structured})[0]
        return {'prefix_text': prefix, 'first_message': calls, 'source_and_call_count': eligible, 'merge': merge}

    def byom(self):
        # Same fields read by the inline getters in serializer.go:184-192.
        model = 0x10eec510
        require(self.g.type_name(model) == 'codeium_common_go_proto.ModelInfo', 'model descriptor')
        fields = self.g.fields(model)
        for key, offset in {'ApiProvider': 0x30, 'ModelName': 0x38, 'BaseUrl': 0x50}.items():
            require(fields[key][0] == offset, 'ModelInfo field ' + key)
        rows = {}
        values = [('same', ('a', 'b', 1), ('a', 'b', 1)), ('first', ('a', 'b', 1), ('x', 'b', 1)),
                  ('second', ('a', 'b', 1), ('a', 'x', 1)), ('both_empty', ('', '', 0), ('', '', 0)),
                  ('left_empty', ('', '', 0), ('a', 'b', 1)), ('right_empty', ('a', 'b', 1), ('', '', 0)),
                  ('enum', ('a', 'b', 1), ('a', 'b', 2)), ('enum_missing_left', ('a', 'b', 0), ('a', 'b', 2)),
                  ('enum_missing_right', ('a', 'b', 1), ('a', 'b', 0)), ('enum_only', ('', '', 1), ('', '', 0))]
        for name, earlier, current in values:
            mem = {}
            for item, addr in [(earlier, STATE), (current, STREAM)]:
                first, second, code = item
                mem.update({addr+0x30: code, addr+0x38: addr+0x80, addr+0x40: len(first),
                            addr+0x50: addr+0x90, addr+0x58: len(second),
                            addr+0x80: first.encode()+b'\0', addr+0x90: second.encode()+b'\0'})
            _, read, _ = self.branch(107380, 0xb0f4db2, {0xb0f4e01: None, 0xb0f4ee6: None, 0xb0f4f16: None},
                                     rax=STATE, rbx=STREAM, mem=mem)
            rows[name] = [list(earlier), list(current), bool(read('rax') & 1)]
        return rows


    def hook_decisions(self):
        invocation = {}
        for name, reason, pos in [('absent', None, 0), ('first', 0, 0), ('last', 0, 1),
                                   ('error', 1, 0), ('terminal', 8, 0), ('continue', 7, 0)]:
            action, _, cpu = self.branch(100896, 0xaef3b80, {
                0xaef3b96: 'failure', 0xaef3d30: 'finish-with-reason',
                0xaef3d71: 'finish-normal', 0xaef3d76: 'next'},
                rax=MACHINE, rdi=STATE, rdx=2, r12=STREAM if reason is not None else 0,
                mem={STATE + 0x10: pos, STREAM: reason or 0})
            invocation[name] = [action, unpack_from('<Q', cpu.mem_read(STATE + 0x10, 8))[0]]
        stops = {}
        for error, result in [(True, 1), (False, None), (False, 0), (False, 1)]:
            action, _, _ = self.branch(100897, 0xaef3e02, {
                0xaef3e0d: 'report-failure', 0xaef40a1: 'next', 0xaef3ed2: 'blocked'},
                rsi=STATE, rdx=0 if result is None else STREAM,
                mem={STATE+0x20: int(error), STREAM: result or 0})
            stops[f'error_{int(error)}_block_{result}'] = action
        for cancelled in (False, True):
            action, _, _ = self.branch(100897, 0xaef3f02, {0xaef3f07: 'cancel', 0xaef3f81: 'notify'},
                                        rax=int(cancelled))
            stops[f'blocked_cancel_{int(cancelled)}'] = action
        for count in (1, 2):
            _, _, cpu = self.branch(100897, 0xaef40a1, {0xaef4100: 'return'}, rax=MACHINE, rdi=STREAM,
                                     mem={MACHINE: STRING, MACHINE+0x20: STATE, STRING+0x68: count})
            ptr, size = unpack_from('<QQ', cpu.mem_read(STATE, 16))
            stops[f'after_first_of_{count}'] = self.data(ptr, size).decode() if size else 'unchanged'
        # Enter immediately after reading the new trajectory length.
        _, _, cpu = self.branch(100897, 0xaef4020, {0xaef409e: 'resume'}, rcx=MACHINE, rax=12,
                                 mem={MACHINE+0x20: STATE, STATE+0x18: 4, STATE+0x20: 5, STATE+0x78: 8})
        ptr, size = unpack_from('<QQ', cpu.mem_read(STATE, 16))
        stops['after_notification'] = {
            'phase': self.data(ptr, size).decode(),
            'InvocationNum': unpack_from('<Q', cpu.mem_read(STATE+0x18, 8))[0],
            'ExecutionInitialNumSteps': unpack_from('<Q', cpu.mem_read(STATE+0x28, 8))[0],
            'TerminationReason': unpack_from('<I', cpu.mem_read(STATE+0x78, 4))[0],
        }
        return {'invocation': invocation, 'stop': stops}

    def planner(self):
        # Start after errors.Is(err, context.Canceled), with the real
        # result of that comparison supplied in AL. No error is executed.
        def terminal(code, cancelled, error):
            return self.branch(100978, 0xaf05b56, {
                0xaf05b68: 'cancelled', 0xaf05cb8: 'error', 0xaf05b93: 'reason-error',
                0xaf05bb3: 'unknown', 0xaf05caf: 'done'}, rax=int(cancelled),
                mem={STACK+0x88: code, STACK+0xa0: int(error)})[0]
        return {str(n): [terminal(n, False, False), terminal(n, False, True), terminal(n, True, True)]
                for n in range(10)}

    def prune(self):
        roles = {}
        for role in (1, 2, 4, 6):
            roles[str(role)] = self.branch(107276, 0xb0df600, {
                0xb0df6eb: 'open', 0xb0df610: 'look-up-result', 0xb0df65a: 'flush'}, r10=role)[0]
        # The flush closure only drops a previously tool-bearing assistant
        # message when no calls, steps, prompt or thinking remain.
        close = {}
        for name, was_calls, was_steps, offset in [
                ('never_tool', 0, 0, 0), ('unpaired_calls', 1, 0, 0), ('unpaired_steps', 0, 1, 0),
                ('calls', 1, 0, 0x60), ('steps', 1, 0, 0x28), ('prompt', 1, 0, 0x40),
                ('thinking', 1, 0, 0xc8)]:
            close[name] = self.branch(107329, 0xb0edf41, {0xb0edf9e: 'drop', 0xb0edfb2: 'keep'},
                           rdx=MACHINE, r9=MACHINE+8, rsi=STATE,
                           mem={MACHINE: was_calls, MACHINE+8: was_steps, STATE: STREAM, STREAM+offset: 1})[0]
        matches = {}
        for name, ids, candidate in [('none', [], 'a'), ('first', ['a', 'b'], 'a'),
                                     ('later', ['a', 'b'], 'b'), ('prefix', ['ab'], 'a')]:
            mem = {STATE: STREAM, STATE+8: len(ids), STATE+16: len(ids), STRING: candidate.encode()}
            for j, value in enumerate(ids):
                data = STRING + 16*(j+1)
                mem.update({STREAM+16*j: data, STREAM+16*j+8: len(value), data: value.encode()})
            _, read, cpu = self.branch(107330, 0xb0ee05b, {0xb0ee0db: None, 0xb0ee0df: None},
                                       rax=STRING, rbx=len(candidate), rdx=STATE, mem=mem)
            matches[name] = [bool(read('rax') & 1), unpack_from('<Q', cpu.mem_read(STATE+8, 8))[0]]
        return {'role': roles, 'after_pruning': close, 'function_step_match_and_left': matches}

    def commands(self):
        # Start after signalOf returns an actual Linux wait signal. The
        # execution context here is the signalled-child path, not a
        # successful wait with an integer exit status of the same value.
        signals = {}
        for sig in range(1, 32):
            branch, _, cpu = self.branch(99848, 0xae40637, {
                0xae407b1: 'exit', 0xae4099c: 'cancel'}, rax=sig, rbx=1,
                mem={STACK+0xd30: STATE, STACK+0x790: MACHINE, STATE: 1})
            state = unpack_from('<Q', cpu.mem_read(MACHINE+0x60, 8))[0]
            code = None
            if branch == 'exit':
                _, code_reg, _ = self.branch(99848, 0xae407be, {0xae407c2: None}, rcx=sig)
                code = code_reg('rcx')
            signals[str(sig)] = [state, branch, code]
        complete = {str(state): self.branch(151838, 0xbf16660, {
            0xbf1666a: 'cancel', 0xbf166f3: 'return-result'}, rax=state)[0] for state in (2, 3)}
        return {'linux_signals': signals, 'complete_by_state': complete}

    def background(self):
        status = {}
        for value in (3, 4, 6, 7):
            _, read, _ = self.branch(107346, 0xb0f0ba0, {0xb0f0bd2: 'render'}, rdx=value)
            verb = self.data(read('rsi'), read('rdx')).decode()
            outcome, _, _ = self.branch(107348, 0xb0f1420, {
                0xb0f1425: 'validation', 0xb0f153c: 'cancel', 0xb0f148f: 'execution',
                0xb0f14ee: 'output'}, rcx=value)
            extra, _, _ = self.branch(107346, 0xb0f1001, {
                0xb0f1006: False, 0xb0f101f: True}, rdx=value)
            status[str(value)] = [verb, outcome, extra]
        option = self.g.ptr(self.reference(107346, 0xb0f105a))
        name = self.g.names[self.g.locate(option)]
        require(name.endswith('messages.WithHideFromUser.func1'), 'cancel option')
        suppressed = [self.branch(107346, 0xb0f0a79, {0xb0f11ea: 'skip', 0xb0f0a86: 'check-recipient'},
                                  mem={STACK: flag})[0] for flag in (0, 1)]
        drain = [self.branch(100996, 0xaf08314, {0xaf08318: 'skip', 0xaf0831f: 'drain'},
                             rax=flag)[0] for flag in (0, 1)]
        remove = [self.branch(100996, 0xaf08345, {0xaf08361: 'retain', 0xaf08349: 'remove'},
                              rbx=flag)[0] for flag in (0, 1)]
        return {'termination': status, 'extra_option': short(name), 'suppress_false_true': suppressed,
                'cancelled_false_true': drain, 'drained_false_true': remove}

    def truncation(self):
        rows = {}
        for delta in (-1, 0, 1, 2):
            limit = 10240
            rows[str(limit + delta)] = self.branch(151469, 0xbeced0a, {
                0xbecef8f: 'retain', 0xbeced13: 'truncate'}, rbx=limit + delta, rcx=limit)[0]
        cuts = []
        for header, marker, maximum in ((294, 62, 10240), (295, 62, 10240), (295, 62, 320)):
            _, read, _ = self.branch(151469, 0xbecee1c, {0xbecee8b: 'truncate'}, rbx=marker,
                                     mem={STACK+0x78: header, STACK+0xf8: maximum})
            budget = read('rcx')
            _, left, cpu = self.branch(43192, 0x9e83895, {0x9e838ae: 'head'}, rdx=budget, rcx=STATE)
            saved = unpack_from('<Q', cpu.mem_read(STACK+0x30, 8))[0]
            _, right, _ = self.branch(43192, 0x9e838bd, {0x9e838d5: 'tail'},
                                      mem={STACK+0x70: STATE, STACK+0x30: saved})
            cuts.append([maximum, header, marker, budget, left('rcx'), right('rcx')])
        spill = [self.branch(151465, 0xbece605, {0xbece60e: 'create', 0xbece817: 'reuse'},
                             rcx=err)[0] for err in (0, 1)]
        return {'over_limit': rows, 'max_header_marker_budget_head_tail': cuts, 'stat_error_false_true': spill}

    def workflow(self):
        view = {}
        for name, kind, status, metadata in (
                ('user', 14, 3, 0), ('planner', 15, 3, 0), ('rejected', 15, 7, 0),
                ('diagnostic', 17, 3, 0), ('system', 101, 3, 0), ('cleared', 101, 5, 0),
                ('generic', 132, 3, STATE), ('no_metadata', 132, 3, 0)):
            view[name] = self.branch(156542, 0xc1839c6, {
                0xc183d2b: 'user', 0xc183cc8: 'planner', 0xc1839fb: 'system',
                0xc1839f5: 'no-text', 0xc183cac: 'no-arguments', 0xc183aa9: 'read-call'},
                rsi=kind, rdx=STREAM, mem={STACK+0xec: status, STREAM+16: metadata, STATE+0x48: 1})[0]
        sizes = {}
        for current, previous, count in ((16777213, 2, 0), (16777214, 2, 0),
                                         (16777215, 2, 0), (10, 16777206, 1), (9, 16777206, 1)):
            action, read, _ = self.branch(156540, 0xc183236, {
                0xc18325c: 'append', 0xc18331a: 'stop'}, rdx=count, rbx=current,
                mem={STACK+0xb8: previous})
            sizes[f'{current}+{previous}+{int(count > 0)}'] = [read('r8'), action]
        runes = {str(n): self.branch(156542, 0xc183c0d, {0xc183c16: 'keep', 0xc183c28: 'truncate'},
                                     rbx=n)[0] for n in (199999, 200000, 200001)}
        upper = {}
        for count, before, limit in ((10, 7, 5), (10, 7, 8), (10, 7, None), (2, 7, 10)):
            _, read, _ = self.branch(156540, 0xc182e6c, {0xc182e86: None}, rax=count,
                                     rdx=before, rcx=STATE if limit is not None else 0,
                                     mem={STATE: limit or 0})
            upper[f'{count}/{before}/{limit}'] = read('rbx')
        return {'step_fields': view, 'encoded_bytes': sizes, 'output_code_points': runes,
                'start_for_length_before_max': upper}

    def jsonschema(self):
        # Function/line evidence is an independent cross-check against the
        # public v6 module. It does not establish the exact vendored revision.
        records = {}
        for i in (94318, 94324, 94326, 94344, 94348, 94350, 94354, 94366, 94509,
                  94530, 94540, 94541, 94542, 94543, 94544, 94545, 94546):
            name = self.g.names[i]
            require('/santhosh_tekuri/jsonschema/v/v6/' in name, 'unexpected validator')
            src, line = self.g.source(i)
            records[str(i)] = [name.rsplit('/', 1)[-1], f'{Path(src).name}:{line}', hex(self.g.entries[i])]
        calls = []
        for pc, _, op, arg in CS.disasm_lite(self.g.text_bytes(94544), self.g.entries[94544]):
            if op != 'call' or not arg.startswith('0x'):
                continue
            name = self.g.names[self.g.locate(int(arg, 16))]
            if name.startswith('math/big.') and 0xac2d540 <= pc <= 0xac2d5a2:
                calls.append([hex(pc), source_position(self.g, 94544, pc), name])
        require([c[2] for c in calls] == ['math/big.(*Rat).SetString', 'math/big.(*Rat).Quo',
                                         'math/big.nat.cmp'], 'decimal decision')
        return {'declarations': records, 'decimal_calls': calls}

    def retry_wait(self):
        out = {}
        for phase in ('POST_INVOCATION', 'GENERATE'):
            for outstanding in (False, True):
                action, _, _ = self.branch(100906, 0xaef5c5d, {
                    0xaef5be6: 'advance', 0xaef5d6e: 'yield'}, rax=MACHINE,
                    mem={MACHINE + 0x20: STATE, STATE: STRING, STATE + 8: len(phase),
                         STRING: phase.encode(), STATE + 0x40: int(outstanding)})
                out[f'{phase}_retry_{int(outstanding)}'] = action
        return out

    def graph(self, i):
        """Intraprocedural branch blocks. Calls remain annotations, including Go interface calls."""
        code = self.insns(i)
        starts = {self.g.entries[i]}
        arcs, unresolved, calls = {}, [], {}
        for pc, (size, op, arg) in code.items():
            if op == 'call':
                calls[pc] = short(self.g.names[self.g.locate(int(arg, 16))]) if arg.startswith('0x') else '*'
            if not (op.startswith('j') or op in ('ret', 'ud2')):
                continue
            targets = []
            if op.startswith('j'):
                if arg.startswith('0x'):
                    addr = int(arg, 16)
                    if addr in code:
                        targets.append(addr)
                    else:
                        unresolved.append(pc)
                elif i in SWITCHES:
                    table_pc, _ = SWITCHES[i]
                    require(table_pc + code[table_pc][0] == pc, f'unexpected switch {i}')
                    targets = sorted(set(self.switch(i)[1]))
                else:
                    unresolved.append(pc)
                if op != 'jmp':
                    targets.append(pc + size)
            require(all(p in code for p in targets), 'jump outside function')
            starts.update(targets)
            if pc + size in code:
                starts.add(pc + size)
            arcs[pc] = targets
        blocks = {}
        for pc, (size, op, arg) in code.items():
            if pc in starts:
                current = blocks[pc] = {'calls': [], 'targets': []}
            current['last'] = pc
            if pc in calls:
                current['calls'].append(calls[pc])
            if pc in arcs:
                current['targets'] = arcs[pc]
            elif pc + size in starts:
                current['targets'] = [pc + size]
        return blocks, unresolved

    def index(self):
        result = {}
        for i in SELECTED:
            graph, unresolved = self.graph(i)
            source, line = self.g.source(i)
            seen = self.edges.get(i, set())
            observed = []
            for addr, block in graph.items():
                pc = block['last']
                for target in block['targets']:
                    if (pc, target) in seen and self.insns(i)[pc][1].startswith('j'):
                        observed.append([hex(pc), hex(target)])
            row = {'name': short(self.g.names[i]), 'source': f'{Path(source).name}:{line}',
                   'entry': hex(self.g.entries[i]), 'blocks': len(graph),
                   'outgoing_edges': sum(len(b['targets']) for b in graph.values()),
                   'unresolved_jumps': list(map(hex, unresolved)),
                   'indirect_calls': sum(b['calls'].count('*') for b in graph.values()),
                   'experiments': self.traces[i]}
            if i in SWITCHES:
                addr, targets = self.switch(i)
                row['switch'] = [hex(addr), list(map(hex, targets))]
            if observed:
                row['taken_by_experiments'] = observed
            if self.traces[i]:
                row['entry_exit_counts'] = [[hex(start), hex(end), count]
                    for (idx, start, end), count in sorted(self.boundaries.items()) if idx == i]
            result[str(i)] = row
        return result

    def dot(self, i):
        graph, _ = self.graph(i)
        code = self.insns(i)
        seen = self.edges.get(i, set())
        yield 'digraph agy {'
        yield '  node [shape=box,fontname="monospace",fontsize=10];'
        for start, block in graph.items():
            pc = block['last']
            _, op, arg = code[pc]
            parts = [f'{start:#x}  {source_position(self.g, i, start)}']
            parts += ['call ' + name.rsplit('.', 1)[-1] for name in block['calls']]
            if op.startswith('j'):
                parts.append(op + ' ' + arg)
            yield f'  b{start:x} [label=' + json.dumps('\n'.join(parts)) + '];'
            for target in block['targets']:
                opts = 'color="#107568",penwidth=2' if (pc, target) in seen else 'color="#b8bdc5"'
                yield f'  b{start:x} -> b{target:x} [{opts}];'
        yield '}'

    def evidence(self):
        self.traces.clear()
        self.boundaries.clear()
        self.edges.clear()
        statuses = enum_values(self.g, 'CortexStepStatus')
        reasons = enum_values(self.g, 'ExecutorTerminationReason')
        types = enum_values(self.g, 'CortexStepType')
        sources = enum_values(self.g, 'CortexStepSource')
        selected = {k: v for k, v in types.items() if v in (2, 14, 15, 27, 101, 132)}
        require(len(selected) == 6, 'missing step type')
        return {
            'sha256': self.g.sha,
            'definitions': {'status': statuses, 'reason': reasons, 'type': selected, 'source': sources},
            'advance': self.advance(), 'step': self.step(), 'after_generate': self.retry_wait(),
            'hook_columns': ['exit', 'phase_write', 'InvocationNum', 'TotalInvocations',
                             'OutputRetryCount', 'GenerateRetry', 'CurrentToolStepIdx'],
            'hook_start_values': [4, 4, 3, 7, 11],
            'hooks': self.hooks(reasons), 'hook_decisions': self.hook_decisions(),
            'gemini_to_proto_and_core': self.protocol(), 'output': self.output(),
            'tool_loop': self.tools(statuses), 'dispatch': self.dispatch(statuses),
            'continuation': self.continuation(), 'history': self.history(), 'pairing': self.prune(),
            'terminal_without_error_with_error_cancelled': self.planner(), 'jsonschema': self.jsonschema(),
            'workflow': self.workflow(),
            'commands': self.commands(), 'background': self.background(), 'truncation': self.truncation(),
            'byom_columns': ['ModelName', 'BaseUrl', 'ApiProvider'],
            'same_byom': self.byom(), 'functions': self.index(),
        }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('cli', type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--check', type=Path)
    group.add_argument('--dot', type=int, choices=SELECTED)
    args = parser.parse_args()
    probe = Decisions(AgY(args.cli))
    evidence = probe.evidence()
    if args.dot:
        print('\n'.join(probe.dot(args.dot)))
    elif args.check:
        require(evidence == json.loads(args.check.read_text()), 'logic snapshot differs')
        print(f"{sum(probe.traces.values())} decision tests in {len(probe.traces)} functions, "
              f"{len(SELECTED)} functions indexed")
    else:
        print(json.dumps(evidence, indent=2, ensure_ascii=False))


if __name__ == '__main__':
    main()
