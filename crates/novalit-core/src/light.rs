//! Light is kept as received. Inspect the file format without rendering it.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

pub const TEXT_LIMIT: usize = 262_144;
pub const PICTURE_LIMIT: usize = 524_288;
pub const INVALID: &str = "Send light as UTF-8 text without NUL (up to 256 KB) or a PNG, JPEG or WebP picture (up to 512 KB).";
pub const MISSING: &str =
    "A PASS needs light. Add what you saw with --light PATH, --light - or the light field.";
pub const DAMAGED: &str = "The saved light is damaged.";

#[derive(Debug)]
pub struct Light {
    pub kind: &'static str,
    pub bytes: Vec<u8>,
}

impl Light {
    pub fn from_bytes(bytes: Vec<u8>) -> Result<Self, &'static str> {
        if bytes.len() > PICTURE_LIMIT {
            return Err(INVALID);
        }
        let kind = if let Some(kind) = picture(&bytes) {
            kind
        } else {
            let text = std::str::from_utf8(&bytes).map_err(|_| INVALID)?;
            if bytes.len() > TEXT_LIMIT
                || text.contains('\0')
                || is_svg(text)
                || bytes.starts_with(b"%PDF-")
            {
                return Err(INVALID);
            }
            "text"
        };
        Ok(Self { kind, bytes })
    }

    pub fn from_body(input: &Value) -> Result<Self, &'static str> {
        let fields = input.as_object().filter(|o| o.len() == 1).ok_or(INVALID)?;
        if let Some(text) = fields.get("text").and_then(Value::as_str) {
            let light = Self::from_bytes(text.as_bytes().to_vec())?;
            if light.kind == "text" {
                return Ok(light);
            }
        }
        if let Some(encoded) = fields.get("picture_base64").and_then(Value::as_str) {
            let light = Self::from_bytes(STANDARD.decode(encoded).map_err(|_| INVALID)?)?;
            if light.kind != "text" {
                return Ok(light);
            }
        }
        Err(INVALID)
    }

    pub fn body(&self) -> Value {
        match self.text() {
            Some(text) => json!({"text":text}),
            None => json!({"picture_base64":STANDARD.encode(&self.bytes)}),
        }
    }
    pub fn text(&self) -> Option<&str> {
        (self.kind == "text")
            .then(|| std::str::from_utf8(&self.bytes).ok())
            .flatten()
    }
    pub fn mime(&self) -> &'static str {
        if self.kind == "text" {
            "text/plain; charset=utf-8"
        } else {
            self.kind
        }
    }
}

fn is_svg(text: &str) -> bool {
    let trimmed = text.trim_start_matches('\u{feff}').trim_start();
    trimmed.starts_with('<') && trimmed.to_ascii_lowercase().contains("<svg")
}

// PNG stores a CRC-32 after each chunk, over its type and data.
fn png_crc(bytes: &[u8]) -> [u8; 4] {
    let mut crc = !0u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xedb88320
            } else {
                crc >> 1
            };
        }
    }
    (!crc).to_be_bytes()
}

// Require the container and its image data, not just a magic prefix.
fn picture(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR") {
        let mut chunks = &b[8..];
        let mut data = false;
        while chunks.len() >= 12 {
            let len = u32::from_be_bytes(chunks[..4].try_into().ok()?) as usize;
            let tag = &chunks[4..8];
            let chunk = chunks.get(..len.checked_add(12)?)?;
            if png_crc(&chunk[4..8 + len]) != chunk[8 + len..] {
                return None;
            }
            chunks = &chunks[chunk.len()..];
            if tag == b"IDAT" && len > 0 {
                data = true
            }
            if tag == b"IEND" {
                return (data && len == 0 && chunks.is_empty()).then_some("image/png");
            }
        }
    }
    if b.starts_with(b"\xff\xd8\xff") && b.ends_with(b"\xff\xd9") {
        let mut segments = &b[2..];
        let mut frame = false;
        while segments.len() >= 4 && segments[0] == 255 {
            if segments[1] == 255 {
                segments = &segments[1..];
                continue;
            }
            let len = u16::from_be_bytes([segments[2], segments[3]]) as usize;
            if len < 2 {
                return None;
            }
            let marker = segments[1];
            segments = segments.get(len + 2..)?;
            if matches!(marker,0xc0..=0xc3|0xc5..=0xc7|0xc9..=0xcb|0xcd..=0xcf) && len >= 11 {
                frame = true
            }
            if marker == 0xda {
                return (frame && len >= 8 && segments.len() > 2).then_some("image/jpeg");
            }
        }
    }
    if b.starts_with(b"RIFF")
        && b.get(8..12) == Some(b"WEBP")
        && u32::from_le_bytes(b[4..8].try_into().ok()?) as usize == b.len() - 8
    {
        let mut chunks = &b[12..];
        let mut data = false;
        while chunks.len() >= 8 {
            let len = u32::from_le_bytes(chunks[4..8].try_into().ok()?) as usize;
            let payload = chunks.get(8..len.checked_add(8)?)?;
            data |= match &chunks[..4] {
                b"VP8 " => payload.get(3..6) == Some(b"\x9d\x01\x2a") && len > 10,
                b"VP8L" => payload.first() == Some(&0x2f) && len > 5,
                b"ANMF" => len > 24 && matches!(&payload[16..20], b"VP8 " | b"VP8L" | b"ALPH"),
                _ => false,
            };
            chunks = chunks.get(8 + len + len % 2..)?;
        }
        return (data && chunks.is_empty()).then_some("image/webp");
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ac_130_exact_limits_and_invalid_inputs() {
        let text = "é".repeat(TEXT_LIMIT / 2);
        assert_eq!(
            Light::from_body(&json!({"text":text})).unwrap().bytes,
            text.as_bytes()
        );
        for invalid in [
            json!({"text":format!("{text}x")}),
            json!({"text":"bad\0text"}),
            json!({"text":"<?xml version=\"1.0\"?><svg/>"}),
            json!({"text":"5","picture_base64":"AA=="}),
            json!({"picture_base64":"5!"}),
            json!({"picture_base64":STANDARD.encode("words")}),
            json!({"picture_base64":STANDARD.encode(vec![0;PICTURE_LIMIT+1])}),
            json!({"unknown":"5"}),
        ] {
            assert_eq!(Light::from_body(&invalid).unwrap_err(), INVALID);
        }
        let png = include_bytes!("../../../docs/images/link.png");
        let webp = include_bytes!("../../../docs/images/phone.webp");
        for (kind, input) in [
            ("image/png", png.as_slice()),
            ("image/webp", webp.as_slice()),
        ] {
            let light = Light::from_bytes(input.to_vec()).unwrap();
            assert_eq!(light.kind, kind);
            assert_eq!(Light::from_body(&light.body()).unwrap().bytes, input);
            assert!(Light::from_bytes(input[..input.len() - 1].to_vec()).is_err());
        }
        // Fill a PNG ancillary chunk to reach the exact picture limit.
        let mut full = png[..png.len() - 12].to_vec();
        let padding = PICTURE_LIMIT - png.len() - 12;
        full.extend((padding as u32).to_be_bytes());
        let start = full.len();
        full.extend(b"npAd");
        full.resize(full.len() + padding, 0);
        full.extend(png_crc(&full[start..]));
        full.extend(&png[png.len() - 12..]);
        assert_eq!(full.len(), PICTURE_LIMIT);
        assert_eq!(Light::from_bytes(full.clone()).unwrap().kind, "image/png");
        full.push(0);
        assert_eq!(Light::from_bytes(full).unwrap_err(), INVALID);
        let mut bad = png.to_vec();
        bad[20] ^= 1;
        assert!(Light::from_bytes(bad).is_err(), "broken PNG header");
        assert_eq!(
            Light::from_bytes(b"log: <svg> rendered".to_vec())
                .unwrap()
                .kind,
            "text"
        );
    }
}
