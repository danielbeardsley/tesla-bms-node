# EG4 12000XP via the WiFi dongle (TCP 8000)

Observed 2026-11-30 from dongle `BJ44300884` at 192.168.1.135, inverter
`44830P0474`, firmware `ceaa-0709`, holding reg 19 (device type) = 54.

Run the passive listener (never writes to the socket):

    npx vite-node src/inverter/luxpower/listen.ts -- 192.168.1.135 --json [--raw capture.txt]

## What the dongle sends without being asked

- On connect: one holding-register dump (fn 3, regs 0–79).
- Every 120 s: a full input-register dump (fn 4) as three frames:
  0–126, 127–253 and 254–380, about 300 ms apart.
- No heartbeats were seen in 10+ minutes.
- All frames use protocol 5. Its layout matches protocol 2: read responses
  carry a byte-count byte, and the CRC16/MODBUS covers the data frame.

For data faster than every 2 minutes we would have to send read requests
(fn 3/4) to the dongle. That's still read-only for the inverter, but it means
writing to the socket, so it hasn't been tried.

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
