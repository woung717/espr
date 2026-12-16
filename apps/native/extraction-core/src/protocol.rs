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
pub fn bookoo_xor(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |sum, byte| sum ^ *byte)
}
/// BOOKOO command frame: 03 0A command data1 data2 XOR(first five bytes).
pub fn bookoo_command(command: u8, data1: u8, data2: u8) -> Vec<u8> {
    let mut b = vec![0x03, 0x0a, command, data1, data2, 0];
    b[5] = bookoo_xor(&b[..5]);
    b
}
pub fn felicita_command(command: u8) -> Vec<u8> {
    vec![command]
}
#[derive(Default)]
pub struct BookooDecoder {
    buffer: Vec<u8>,
}
impl BookooDecoder {
    /// BOOKOO notifications are fixed 20-byte frames with an XOR checksum.
    pub fn push(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        self.buffer.extend_from_slice(data);
        let mut out = vec![];
        while self.buffer.len() >= 20 {
            if self.buffer[0] != 0x03 || bookoo_xor(&self.buffer[..19]) != self.buffer[19] {
                self.buffer.remove(0);
                continue;
            }
            out.push(self.buffer.drain(..20).collect());
        }
        out
    }
}
#[derive(Default)]
pub struct FelicitaDecoder {
    buffer: Vec<u8>,
}
impl FelicitaDecoder {
    /// Felicita notifications are fixed 18-byte frames beginning with 01 02.
    pub fn push(&mut self, data: &[u8]) -> Vec<Vec<u8>> {
        self.buffer.extend_from_slice(data);
        let mut out = vec![];
        while self.buffer.len() >= 18 {
            if self.buffer[0] != 0x01 || self.buffer[1] != 0x02 {
                self.buffer.remove(0);
                continue;
            }
            out.push(self.buffer.drain(..18).collect());
        }
        out
    }
}
/// BOOKOO 0x0B measurement: signed weight grams and signed flow g/s.
pub fn bookoo_measurement(frame: &[u8]) -> Option<(f64, Option<f64>)> {
    if frame.len() != 20
        || frame[0] != 0x03
        || frame[1] != 0x0b
        || bookoo_xor(&frame[..19]) != frame[19]
    {
        return None;
    }
    let p = &frame[2..19];
    let sign = |byte: u8| match byte {
        0x2b => Some(1.0),
        0x2d => Some(-1.0),
        _ => None,
    };
    let weight_sign = sign(p[4])?;
    let weight_raw = ((p[5] as u32) << 16 | (p[6] as u32) << 8 | p[7] as u32) as f64;
    let weight = weight_sign * weight_raw / 100.0;
    let weight = if weight == 0.0 { 0.0 } else { weight };
    let flow_sign = sign(p[8])?;
    let flow_raw = ((p[9] as u16) << 8 | p[10] as u16) as f64;
    let flow = flow_sign * flow_raw / 100.0;
    let flow = if flow == 0.0 { 0.0 } else { flow };
    if p[11] > 100 {
        return None;
    }
    Some((weight, Some(flow)))
}
/// Felicita 18-byte measurement frame. Weight is normalized to grams.
pub fn felicita_measurement(frame: &[u8]) -> Option<(f64, Option<f64>)> {
    if frame.len() != 18 || frame[0] != 0x01 || frame[1] != 0x02 {
        return None;
    }
    let sign = match frame[2] {
        0x2b | 0x20 | 0x00 => 1.0,
        0x2d => -1.0,
        _ => return None,
    };
    let mut raw = 0u32;
    for byte in &frame[3..=8] {
        if !byte.is_ascii_digit() {
            return None;
        }
        raw = raw * 10 + u32::from(*byte - b'0');
    }
    let unit = [
        frame[9].to_ascii_lowercase(),
        frame[10].to_ascii_lowercase(),
    ];
    let magnitude = match unit {
        [b' ', b'g'] | [b'g', b' '] => f64::from(raw) / 100.0,
        [b'o', b'z'] => f64::from(raw) / 1000.0 * 28.349523125,
        _ => return None,
    };
    let weight = sign * magnitude;
    let weight = if weight == 0.0 { 0.0 } else { weight };
    Some((weight, None))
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
