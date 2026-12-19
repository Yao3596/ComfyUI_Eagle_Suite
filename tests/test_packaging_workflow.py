"""Offline checks for the draggable packaging background example."""

import json
from pathlib import Path
import unittest


EXAMPLE = Path(__file__).resolve().parents[1] / "example_workflows/eagle_packaging_background.json"


class PackagingWorkflowTest(unittest.TestCase):
    def setUp(self):
        self.graph = json.loads(EXAMPLE.read_text(encoding="utf-8"))
        self.nodes = {node["id"]: node for node in self.graph["nodes"]}
        self.links = {link[0]: link for link in self.graph["links"]}

    def node(self, kind):
        matches = [n for n in self.nodes.values() if n["type"] == kind]
        self.assertEqual(len(matches), 1, kind)
        return matches[0]

    def upstream(self, kind, name):
        slot = next(i for i in self.node(kind)["inputs"] if i["name"] == name)
        _, source, index, *_ = self.links[slot["link"]]
        return self.nodes[source]["type"], index

    def test_frontend_connections(self):
        self.assertEqual(self.graph["version"], 0.4)
        self.assertEqual(len(self.nodes), len(self.graph["nodes"]))
        self.assertEqual(len(self.links), len(self.graph["links"]))
        for key, source, index, dest, slot, kind in self.links.values():
            output = self.nodes[source]["outputs"][index]
            port = self.nodes[dest]["inputs"][slot]
            self.assertIn(key, output["links"])
            self.assertEqual(key, port["link"])
            self.assertEqual((output["type"], port["type"]), (kind, kind))
            self.assertLess(self.nodes[source]["order"], self.nodes[dest]["order"])

    def test_mask_polarity_and_full_resolution_composite(self):
        studio = "EaglePackagingStudio"
        sampling = "ImageScaleToTotalPixels"
        composite = "ImageCompositeMasked"
        self.assertEqual(self.node(studio)["widgets_values"], [""])
        self.assertEqual(self.upstream(sampling, "image"), (studio, 0))
        self.assertEqual(self.node(sampling)["widgets_values"][2], 8)
        self.assertEqual(self.upstream("VAEEncodeForInpaint", "pixels"), (sampling, 0))
        self.assertEqual(self.upstream("VAEEncodeForInpaint", "mask"), (studio, 2))
        self.assertEqual(self.upstream("KSampler", "latent_image"), ("VAEEncodeForInpaint", 0))
        self.assertEqual(self.upstream("VAEDecode", "samples"), ("KSampler", 0))
        self.assertEqual(self.upstream("GetImageSize", "image"), (studio, 0))
        self.assertEqual(self.upstream("ImageScale", "width"), ("GetImageSize", 0))
        self.assertEqual(self.upstream("ImageScale", "height"), ("GetImageSize", 1))
        self.assertEqual(self.upstream("ImageScale", "image"), ("VAEDecode", 0))
        self.assertEqual(self.node("ImageScale")["widgets_values"][-1], "disabled")
        self.assertEqual(self.upstream(composite, "destination"), ("ImageScale", 0))
        self.assertEqual(self.upstream(composite, "source"), (studio, 0))
        self.assertEqual(self.upstream(composite, "mask"), (studio, 3))
        self.assertEqual(self.node(composite)["widgets_values"], [0, 0, False])
        self.assertEqual(self.upstream("PreviewImage", "images"), (composite, 0))


if __name__ == "__main__":
    unittest.main()
