"""Large answers go out compressed only to someone who said they can read it."""
import gzip
import json
from types import SimpleNamespace

import pytest

from apps.api.services.big_json import big_json, takes_gzip

PAYLOAD = {"rows": [{"n": i, "name": "é"} for i in range(500)]}


@pytest.mark.parametrize("header, wanted", [
    ("gzip", True), ("gzip, deflate, br", True), ("br;q=1.0, gzip;q=0.8", True), ("GZIP ; Q=0.5", True), ("x-gzip", True),
    ("*", True), ("*;q=0, gzip", True), ("gzip;q=0.001", True),
    ("gzip;q=0", False), ("gzip;q=0.000, br", False), ("gzip;q=0, *", False), ("*;q=0", False), ("br", False),
    ("identity", False), ("notgzip", False), ("gzip;q=wrong", False), ("", False), (None, False),
])
def test_what_the_header_allows(header, wanted):
    assert takes_gzip(header) is wanted
    request = SimpleNamespace(headers={} if header is None else {"accept-encoding": header})
    r = big_json(PAYLOAD, request)
    assert ("content-encoding" in r.headers) is wanted
    assert r.headers["vary"] == "Accept-Encoding"
    assert json.loads(gzip.decompress(r.body) if wanted else r.body) == PAYLOAD


def test_small_answers_and_no_request_stay_plain():
    asks = SimpleNamespace(headers={"accept-encoding": "gzip"})
    assert "content-encoding" not in big_json({"a": 1}, asks).headers
    assert "content-encoding" not in big_json(PAYLOAD).headers
