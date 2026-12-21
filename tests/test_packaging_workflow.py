"""Offline graph, channel and image-size checks for both packaging examples."""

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
        node = self.node(kind) if isinstance(kind, str) else kind
        slot = next(i for i in node["inputs"] if i["name"] == name)
        _, source, index, *_ = self.links[slot["link"]]
        return self.nodes[source]["type"], index

    def test_frontend_connections(self):
        self.assertEqual(self.graph["version"], 0.4)
        self.assertEqual(len(self.nodes), len(self.graph["nodes"]))
        self.assertEqual(len(self.links), len(self.graph["links"]))
        self.assertEqual(self.node("EaglePackagingWorkbench")["widgets_values"], [""])
        self.assertEqual(self.upstream("EaglePackagingChannels", "package"), ("EaglePackagingWorkbench", 0))
        channels = self.node("EaglePackagingChannels")["outputs"]
        self.assertEqual(len(channels), 31)
        self.assertGreaterEqual(self.node("EaglePackagingChannels")["size"][1], len(channels) * 20 + 10)
        self.assertEqual([(p["name"], p["type"]) for p in channels[26:]], [
            ("物体分区图", "IMAGE"), ("颜色对照 JSON", "STRING"),
            ("颜色提示词", "STRING"), ("含分区图", "BOOLEAN"),
            ("色幕图", "IMAGE"),
        ])
        self.assertEqual(channels[30]["links"], [])
        self.assertNotIn("ImageScaleToTotalPixels", {n["type"] for n in self.nodes.values()})
        for key, source, index, dest, slot, kind in self.links.values():
            output = self.nodes[source]["outputs"][index]
            port = self.nodes[dest]["inputs"][slot]
            self.assertIn(key, output["links"])
            self.assertEqual(key, port["link"])
            self.assertEqual((output["type"], port["type"]), (kind, kind))
            self.assertLess(self.nodes[source]["order"], self.nodes[dest]["order"])

    def test_mask_polarity_and_full_resolution_composite(self):
        studio = "EaglePackagingChannels"
        composite = "ImageCompositeMasked"
        self.assertEqual(self.upstream("VAEEncodeForInpaint", "pixels"), (studio, 0))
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


    def test_creative_graph(self):
        path = EXAMPLE.with_name("eagle_packaging_creative.json")
        self.graph = json.loads(path.read_text(encoding="utf-8"))
        self.nodes = {node["id"]: node for node in self.graph["nodes"]}
        self.links = {link[0]: link for link in self.graph["links"]}
        self.test_frontend_connections()
        studio = "EaglePackagingChannels"
        encoders = [n for n in self.nodes.values() if n["type"] == "VAEEncode"]
        self.assertEqual(len(encoders), 2)
        for encoder in encoders:
            self.assertEqual(self.upstream(encoder, "pixels"), (studio, 6))
        self.assertEqual(self.upstream("TextEncodeQwenImage21", "images.image_1"), (studio, 6))
        self.assertEqual(self.upstream("TextEncodeH3Edit", "source_image"), (studio, 6))
        self.assertEqual(self.upstream("EagleMossLayoutDirector", "reference_images"), (studio, 10))
        # Preserve the post-decode resize. Model latent grids may round the
        # size even when the input already matches the workbench frame.
        resizers = [n for n in self.nodes.values() if n["type"] == "ImageScale"]
        self.assertEqual(len(resizers), 4)
        for resizer in resizers:
            self.assertEqual(self.upstream(resizer, "width"), (studio, 11))
            self.assertEqual(self.upstream(resizer, "height"), (studio, 12))
        results = {n["widgets_values"][0].split("/")[-1]: n
                   for n in self.nodes.values() if n["type"] == "SaveImage"}
        self.assertEqual(len(results), 5)
        self.assertEqual({name for name, n in results.items() if n["mode"] == 0}, {"Krea2", "Anima"})
        self.assertEqual(self.node("TextEncodeQwenImage21")["mode"], 2)
        self.assertEqual(self.node("TextEncodeH3Edit")["mode"], 2)
        layout = self.node("EagleMossLayoutDirector")
        self.assertEqual(layout["mode"], 2)
        self.assertEqual(json.loads(layout["widgets_values"][0])["width"], 896)
        self.assertFalse(any(n["type"] == "LoadImage" for n in self.nodes.values()))
        for name, result in results.items():
            incoming = self.nodes[self.links[result["inputs"][0]["link"]][1]]
            if name not in ("Anima", "MOSS"):
                self.assertEqual(incoming["type"], "ImageCompositeMasked")
                for key, slot in (("mask", 3), ("source", 0)):
                    item = next(i for i in incoming["inputs"] if i["name"] == key)
                    self.assertEqual(self.links[item["link"]][1:3],
                                     [self.node("EaglePackagingChannels")["id"], slot])


if __name__ == "__main__":
    unittest.main()
