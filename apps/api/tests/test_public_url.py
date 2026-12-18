"""Links meant for others use the server's public address (fork)."""
from unittest.mock import PropertyMock, patch

from apps.api.config import Settings
from apps.api.routers import instance_branding as ib


def test_the_public_address_is_frontend_url():
    with patch.object(Settings, "frontend_origin", new_callable=PropertyMock, return_value="https://review.example.com"):
        assert ib.get_public_url() == {"origin": "https://review.example.com"}


def test_no_address_when_it_is_the_default():
    with patch.object(Settings, "frontend_origin", new_callable=PropertyMock, return_value="http://localhost:3000"):
        assert ib.get_public_url() == {"origin": None}
