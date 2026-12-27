"""The USB launcher must never guess a target or replace unrelated reverse mappings."""

import unittest
from unittest.mock import patch

from radio import usb


class DeviceTest(unittest.TestCase):
    other = "frame device usb:10-3 product:107K model:107K device:107K transport_id:1\n"
    phone = "pixel device usb:1-2 model:Pixel_9_Pro_XL device:komodo transport_id:7\n"

    def test_only_the_authorized_usb_pixel(self):
        self.assertEqual(usb.transport(self.other + self.phone), "7")
        for data in [
            self.other,
            self.phone * 2,
            self.phone.replace(" device ", " unauthorized "),
            self.phone.replace("usb:1-2", "wifi"),
        ]:
            with self.assertRaises(SystemExit):
                usb.transport(data)

    def test_partial_setup_unwinds_only_our_mapping(self):
        with patch.object(usb, "adb") as adb:
            adb.side_effect = ["", RuntimeError("busy"), ""]
            with self.assertRaises(RuntimeError), usb.mappings("7", "/test"):
                self.fail("Should not run with a port collision")
            self.assertEqual(
                [c.args for c in adb.call_args_list],
                [
                    (
                        "-t",
                        "7",
                        "reverse",
                        "--no-rebind",
                        "tcp:8787",
                        "localfilesystem:/test/8787",
                    ),
                    (
                        "-t",
                        "7",
                        "reverse",
                        "--no-rebind",
                        "tcp:7880",
                        "localfilesystem:/test/7880",
                    ),
                    ("-t", "7", "reverse", "--remove", "tcp:8787"),
                ],
            )
