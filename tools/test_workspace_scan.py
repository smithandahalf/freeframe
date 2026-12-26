"""Synthetic tests. No footage, network, scanner or credentials needed."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

import workspace_scan as adapter


class ScanTest(unittest.TestCase):
    def test_blocks_other_hosts_before_download(self):
        for url in ('http://trusted.invalid/a', 'https://trusted.invalid@other.invalid/',
                    'https://trusted.invalid.other.invalid/a', 'https://trusted.invalid:8080/a'):
            with self.assertRaises(ValueError):
                adapter.download(url, 'https://trusted.invalid', None, None)

    def test_encrypted_handoff_and_cleanup(self):
        cipher = AESGCM(bytes(32))
        scan = 'a' * 64
        request = {'job': {'spans': [[0, 1]]}, 'url': 'https://trusted.invalid/test'}
        packet = bytes(12) + cipher.encrypt(bytes(12), json.dumps(request).encode(),
                                             ('request:' + scan).encode())
        replies = []
        with tempfile.TemporaryDirectory() as folder:
            stub = Path(folder) / 'fake.sh'
            stub.write_text('printf "%032d" 0 > "$3"\necho AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA= >&2\n')
            args = SimpleNamespace(scanner=stub, media='https://trusted.invalid', model=None)
            with patch.object(adapter, 'download') as download:
                adapter.handle(args, cipher, lambda *args: replies.append(args), scan, packet)
                self.assertFalse(download.call_args.args[2].parent.exists())
            self.assertEqual([r[0] for r in replies], ['analyzing', 'complete'])
            result = replies[-1][-1]
            plain = cipher.decrypt(result[:12], result[12:], ('result:' + scan).encode())
            self.assertEqual(plain, bytes(32) + b'0' * 32)
