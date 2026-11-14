#[derive(Debug)]
pub struct Frame {
    pub code: u8,
    pub op: u8,
    pub payload: Vec<u8>,
}
pub fn machine(code: u8, payload: &[u8]) -> Vec<u8> {
    let len = payload.len() + 5;
    let mut b = vec![0x7f, (len >> 8) as u8, len as u8, 0, code];
    b.extend(payload);
    b[3] = b
        .iter()
        .enumerate()
        .filter(|(i, _)| *i != 3)
        .fold(0u8, |s, (_, v)| s.wrapping_add(*v));
    b
}
pub fn crc(bytes: &[u8]) -> u16 {
    let mut c = 0xffff;
    for b in bytes {
        c ^= *b as u16;
        for _ in 0..8 {
            c = (c >> 1) ^ if c & 1 != 0 { 0xa001 } else { 0 }
        }
    }
    c
}
pub fn scale(op: u8, code: u8, payload: &[u8]) -> Vec<u8> {
    let mut b = vec![
        0xa5,
        0x5a,
        op,
        code,
        (payload.len() >> 8) as u8,
        payload.len() as u8,
    ];
    b.extend(payload);
    let c = crc(&b);
    b.extend([(c >> 8) as u8, c as u8]);
    b
}
#[derive(Default)]
pub struct Decoder {
    buffer: Vec<u8>,
    fragment: Vec<u8>,
    fragment_code: Option<u8>,
    since: f64,
}
impl Decoder {
    pub fn push(&mut self, data: &[u8], machine: bool, now: f64) -> Vec<Frame> {
        if now - self.since > 5000.0 {
            self.buffer.clear();
            self.fragment.clear();
            self.fragment_code = None;
        }
        self.since = now;
        let mut out = vec![];
        for b in data {
            self.buffer.push(*b);
            loop {
                if self.buffer.is_empty() {
                    break;
                }
                let min = if machine { 5 } else { 6 };
                if self.buffer.first() != Some(&if machine { 0x7e } else { 0xa5 })
                    || (!machine && self.buffer.len() > 1 && self.buffer[1] != 0x5a)
                {
                    self.buffer.remove(0);
                    if self.buffer.is_empty() {
                        break;
                    }
                    continue;
                }
                if self.buffer.len() < min {
                    break;
                }
                let len = if machine {
                    (((self.buffer[1] & 0x3f) as usize) << 8) + self.buffer[2] as usize
                } else {
                    8 + ((self.buffer[4] as usize) << 8) + self.buffer[5] as usize
                };
                if len < min || len > if machine { 4096 } else { 1032 } {
                    self.buffer.remove(0);
                    continue;
                }
                if self.buffer.len() < len {
                    break;
                }
                let raw: Vec<_> = self.buffer.drain(..len).collect();
                if machine {
                    let sum = raw
                        .iter()
                        .enumerate()
                        .filter(|(i, _)| *i != 3)
                        .fold(0u8, |s, (_, v)| s.wrapping_add(*v));
                    if sum != raw[3] {
                        continue;
                    }
                    let part = raw[1] >> 6;
                    let code = raw[4];
                    let payload = &raw[5..];
                    if part == 0 {
                        out.push(Frame {
                            code,
                            op: 0,
                            payload: payload.to_vec(),
                        })
                    } else if part == 1 {
                        self.fragment = payload.to_vec();
                        self.fragment_code = Some(code)
                    } else if self.fragment_code == Some(code) {
                        self.fragment.extend(payload);
                        if self.fragment.len() > 4096 {
                            self.fragment.clear();
                            self.fragment_code = None;
                        } else if part == 3 {
                            out.push(Frame {
                                code,
                                op: 0,
                                payload: std::mem::take(&mut self.fragment),
                            });
                            self.fragment_code = None;
                        }
                    }
                } else {
                    // Original DOT skips receive CRC; BASIC3/ESPRO accept reports even with CRC mismatch.
                    out.push(Frame {
                        code: raw[3],
                        op: raw[2],
                        payload: raw[6..len - 2].to_vec(),
                    });
                }
                if self.buffer.is_empty() {
                    break;
                }
            }
        }
        out
    }
}
pub fn measurement(
    payload: &[u8],
    legacy: bool,
    unit: &str,
    sensor: &str,
) -> Option<(f64, Option<f64>, bool)> {
    if legacy {
        let dual = payload.first() == Some(&0x10);
        if payload.len() < if dual { 9 } else { 5 } {
            return None;
        }
        let total = i32::from_le_bytes(payload[1..5].try_into().ok()?) as f64 / 10.0;
        let down = if dual {
            i32::from_le_bytes(payload[5..9].try_into().ok()?) as f64 / 10.0
        } else {
            total
        };
        return Some((
            match sensor {
                "down" => down,
                "up" => (total - down).max(0.0),
                _ => total,
            },
            None,
            false,
        ));
    }
    if payload.len() < 8 || !["g", "oz"].contains(&unit) {
        return None;
    }
    let factor = if unit == "oz" {
        28.349523125 / 100.0
    } else {
        0.1
    };
    Some((
        i32::from_be_bytes(payload[0..4].try_into().ok()?) as f64 * factor,
        Some(i16::from_be_bytes(payload[4..6].try_into().ok()?) as f64 * factor),
        payload.get(8).is_some_and(|b| *b != 0),
    ))
}
