"""Issue ephemeral local test certificates in memory. Output goes to the test subprocess pipe."""
import datetime as dt
import json
import ipaddress
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID as Usage, NameOID

if sys.stdout.isatty():
    sys.exit("Run the Node test suite instead.")

now = dt.datetime.now(dt.timezone.utc)

def issue(label, role=None, issuer=None):
    key = ec.generate_private_key(ec.SECP384R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, label)])
    signer = issuer[0] if issuer else key
    parent = issuer[1].subject if issuer else name
    b = (x509.CertificateBuilder().subject_name(name).issuer_name(parent)
         .public_key(key.public_key()).serial_number(x509.random_serial_number())
         .not_valid_before(now - dt.timedelta(minutes=2))
         .not_valid_after(now + dt.timedelta(minutes=15))
         .add_extension(x509.BasicConstraints(ca=not role, path_length=None), critical=True))
    if role:
        b = b.add_extension(x509.ExtendedKeyUsage([role]), critical=False)
    if role == Usage.SERVER_AUTH:
        b = b.add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]), critical=False)
    return key, b.sign(signer, hashes.SHA384())

def pem(pair):
    return {
        "key": pair[0].private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                     serialization.NoEncryption()).decode(),
        "cert": pair[1].public_bytes(serialization.Encoding.PEM).decode(),
    }

ca = issue("Temporary lab issuer")
print(json.dumps({
    "ca": ca[1].public_bytes(serialization.Encoding.PEM).decode(),
    "server": pem(issue("localhost", Usage.SERVER_AUTH, ca)),
    "client": pem(issue("fixture-device", Usage.CLIENT_AUTH, ca)),
}))
