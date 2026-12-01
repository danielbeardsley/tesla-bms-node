# EG4 12000XP via the WiFi dongle (TCP 8000)

Observed 2026-11-30 from dongle `BJ44300884` at 192.168.1.135, inverter
`44830P0474`, firmware `ceaa-0709`, holding reg 19 (device type) = 54.

Run the listener. Without `--poll` it's passive and never writes to the
socket. With `--poll <s>` (minimum 5) it sends input-register READ requests
on that interval:

    npx vite-node src/inverter/luxpower/listen.ts -- 192.168.1.135 --json [--poll 10] [--raw capture.txt]

## What the dongle sends without being asked

- On connect: one holding-register dump (fn 3, regs 0–79).
- Every 120 s: a full input-register dump (fn 4) as three frames:
  0–126, 127–253 and 254–380, about 300 ms apart.
- No heartbeats were seen in 10+ minutes.
- All frames use protocol 5. Its layout matches protocol 2: read responses
  carry a byte-count byte, and the CRC16/MODBUS covers the data frame.

## Polling with read requests (tested 2026-12-01)

- A 38-byte request is accepted: protocol 2, action 0, fn 3 or 4, the
  inverter serial, start register and count. The reply still comes back as
  protocol 5, with a byte-count byte.
- Up to 127 registers per request works for both inputs (0–380) and holdings
  (0–507).
- Round trip is about 240 ms. The dongle handles requests one at a time, about
  one every 200 ms. At 150 ms spacing requests queue up (latency grew to
  ~1 s). At 50 ms spacing it **dropped 4 of 20**. Wait for each reply, or
  space requests at least 300 ms apart.
- A full input refresh (3 × 127 registers) takes about 0.75 s. `--poll 10`
  ran without problems alongside the dongle's own 2-minute dumps; replies
  interleave and are matched by start register.

## Inverter settings seen (holding regs, 2026-12-01)

These come from the inverter's own config. With BMS comms active, the BMS
limits (input 81–84) take precedence over the voltage-based ones.

| reg | value | meaning |
|---|---|---|
| 21 | 0x381 | FuncEn: EPS on, AC charge enabled, normal (not standby) |
| 99/100 | 57.4 V / 42.0 V | lead-acid charge ref / cutoff (unused with BMS) |
| 101/102 | 250 A / 250 A | charge / discharge current limits |
| 105 | 60 % | on-grid end-of-discharge SOC |
| 125 | 9 % | off-grid (EPS) cutoff SOC |
| 145 | 0 | output priority: battery first |
| 147/148 | 50 Ah / 48.0 V | configured battery capacity / nominal V |
| 160/161 | 20 % / 25 % | AC charge start / end SOC |
| 168 | 100 A | AC charge battery current |
| 205 | 0 | grid type: split-phase 240 |
| 227/228 | 101 / 59.5 V | system charge SOC limit (101 = never stop) / V limit |

## Verified against live data

- Input 81–84 (BMS charge/discharge amps, charge volts, cutoff volts) read
  280 A / 280 A / 49.5 V / 39.0 V. Those are exactly `config.json`'s battery
  limits, so 81/82 scale by ÷10, not the ÷100 the spec says.
- Input 193/194 are grid L1N/L2N volts (~119.5 V / ~121.8 V), not PF_T as the
  PDF says.
- Input 203 + 204 (per-leg grid import) sum to input 27 (total import).
- Input 170 (load W) equals grid import while the battery is idle.
- EPS lifetime energy: L1 + L2 (135 + 137) ≈ the total in 54–55.
- Energy registers are ÷10 kWh. The "today" counters reset at midnight local
  time. Lifetime import (58) rose 0.4 over ~12 min at ~1.45 kW (expected
  ~0.29 kWh). That's quantized to 0.1 kWh with fuzzy window edges, so it's a
  rough match.
- Holding 12–14 clock matches wall time (local time, not UTC).
- Input 69–70 runtime advances 1 s/s.

## Quirks on this setup

- Input 99–104 and 106 (BMS fault/warn, cell V/temp, cycle count) read a
  constant `0x6659`. The BMS talks Pylontech over RS485, and the inverter
  doesn't fill these from that path.
- Input 97 (BMS capacity) reads 60 Ah, which doesn't match the ~910 Ah pack.
  Unexplained.
- Input 123 is a seconds counter that wraps at 65536. It is not gen power.
- Input 211 is undocumented but tracks load power (170) almost exactly.
  212 holds small values (0–2).
- Input 0 (state) has read 0x11 the whole time, battery idle and grid powering
  the load. That code isn't in any status table found so far.
