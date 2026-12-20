//! Minimal Ed25519 X.509 v3 loopback identity; nothing persists to disk.
use aws_lc_rs::signature::{Ed25519KeyPair, KeyPair};
use rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer};
use time::{Duration, OffsetDateTime};
use tokio_rustls::TlsAcceptor;

fn der(tag: u8, bytes: &[u8]) -> Vec<u8> {
    let mut out = vec![tag];
    match bytes.len() {
        n @ 0..=127 => out.push(n as u8),
        n @ 128..=255 => out.extend([0x81, n as u8]),
        n => {
            out.push(0x82);
            out.extend(u16::try_from(n).unwrap().to_be_bytes());
        }
    }
    out.extend(bytes);
    out
}
fn seq(parts: &[Vec<u8>]) -> Vec<u8> {
    der(0x30, &parts.concat())
}
fn bits(bytes: &[u8]) -> Vec<u8> {
    der(3, &[&[0][..], bytes].concat())
}
fn utc(t: OffsetDateTime) -> Vec<u8> {
    let stamp = format!(
        "{:02}{:02}{:02}{:02}{:02}{:02}Z",
        t.year() % 100,
        t.month() as u8,
        t.day(),
        t.hour(),
        t.minute(),
        t.second()
    );
    der(0x17, stamp.as_bytes())
}

pub fn identity() -> (Vec<u8>, TlsAcceptor) {
    let key = Ed25519KeyPair::generate().unwrap();
    let alg = seq(&[der(6, &[43, 101, 112])]); // id-Ed25519
    let cn = seq(&[der(6, &[85, 4, 3]), der(12, b"localhost")]);
    let name = seq(&[der(0x31, &cn)]);
    let now = OffsetDateTime::now_utc();
    let san = seq(&[der(0x82, b"localhost"), der(0x87, &[127, 0, 0, 1])]);
    let ext = seq(&[der(6, &[85, 29, 17]), der(4, &san)]);
    let tbs = seq(&[
        der(0xa0, &der(2, &[2])),
        der(2, &[1]),
        alg.clone(),
        name.clone(),
        seq(&[utc(now - Duration::days(1)), utc(now + Duration::days(1))]),
        name,
        seq(&[alg.clone(), bits(key.public_key().as_ref())]),
        der(0xa3, &seq(&[ext])),
    ]);
    let signature = key.sign(&tbs);
    let cert = seq(&[tbs, alg, bits(signature.as_ref())]);
    let private = PrivatePkcs8KeyDer::from(key.to_pkcs8v1().unwrap().as_ref().to_vec());
    let cfg =
        ServerConfig::builder_with_provider(rustls::crypto::aws_lc_rs::default_provider().into())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![cert.clone().into()], private.into())
            .unwrap();
    (cert, TlsAcceptor::from(std::sync::Arc::new(cfg)))
}
