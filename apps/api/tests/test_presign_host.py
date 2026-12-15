"""Storage addresses per page address (fork)."""
from apps.api.config import settings
from apps.api.services import s3_service


def test_the_tailscale_address_gets_its_own_storage_address(monkeypatch):
    monkeypatch.setattr(settings, "s3_public_endpoints_by_host",
                        "smith-nas.tail2c2224.ts.net=https://smith-nas.tail2c2224.ts.net:8443/")
    assert s3_service.public_endpoint_for_host("smith-nas.tail2c2224.ts.net") == "https://smith-nas.tail2c2224.ts.net:8443"
    assert s3_service.public_endpoint_for_host("Smith-NAS.tail2c2224.ts.net:443") == "https://smith-nas.tail2c2224.ts.net:8443"
    assert s3_service.public_endpoint_for_host("frame.example.com") is None
    assert s3_service.public_endpoint_for_host(None) is None


def test_a_request_from_it_signs_for_that_address(monkeypatch):
    monkeypatch.setattr(settings, "s3_public_endpoints_by_host", "nas.ts.net=https://nas.ts.net:8443")
    monkeypatch.setattr(s3_service, "_is_aws_s3", lambda: False)
    token = s3_service.use_endpoint_for_request("nas.ts.net")
    try:
        url = s3_service.generate_presigned_get_url("raw/x.mov")
    finally:
        s3_service.reset_endpoint(token)
    assert url.startswith("https://nas.ts.net:8443/")
