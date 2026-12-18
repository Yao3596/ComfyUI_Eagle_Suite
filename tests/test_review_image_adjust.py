"""Contracts for non-destructive review grading and its saved recipe."""

import importlib.util
import json
from pathlib import Path
import unittest

import torch


path = Path(__file__).resolve().parents[1] / "eagle_suite" / "review_image_adjust.py"
spec = importlib.util.spec_from_file_location("review_image_adjust", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
parse = module.parse_review_adjustments
apply = module.apply_review_adjustments


class ReviewAdjustRecipeTests(unittest.TestCase):
    def test_defaults_json_roundtrip_and_independent_upscale(self):
        defaults = parse(None)
        self.assertFalse(defaults["enabled"])
        self.assertFalse(defaults["upscale"]["enabled"])
        self.assertEqual(parse(""), defaults)
        self.assertEqual(parse(json.dumps(defaults)), defaults)
        self.assertEqual(defaults["levels"], {"black": 0., "white": 1., "gamma": 1., "output_black": 0., "output_white": 1.})
        stored = parse({"enabled": False, "exposure": 2, "upscale": {"enabled": True, "source": "external"}})
        self.assertFalse(stored["enabled"])
        self.assertTrue(stored["upscale"]["enabled"])
        self.assertEqual(stored["upscale"]["source"], "external")
        defaults["curves"]["red"][0][1] = .4
        self.assertEqual(parse(None)["curves"]["red"][0][1], 0.)

    def test_rejects_invalid_json_unknown_keys_and_nonfinite_numbers(self):
        for recipe in ("[]", "null", '{"exposure":NaN}', '{"exposure":Infinity}',
                       '{"enabled":true,"enabled":false}', {"enabled": 1},
                       {"exposure": "1"}, {"exposure": True}, {"exposure": float("nan")},
                       {"exposure": float("inf")}, {"exposure": 5.1}, {"saturation": -1},
                       {"contrast": 0}, {"temperature": 1.1}, {"tint": -1.1}, {"mystery": 1},
                       {"levels": {"gamma": 0}}, {"levels": {"black": .8, "white": .4}},
                       {"levels": {"output_black": .9, "output_white": .5}},
                       {"upscale": {"factor": 9}}, {"upscale": {"width": 0}},
                       {"upscale": {"multiple": 1.5}}, {"upscale": {"source": "url"}},
                       {"upscale": {"model": "../outside.pth"}},
                       {"upscale": {"model": "C:/outside.pth"}}):
            with self.subTest(recipe=recipe):
                with self.assertRaises(ValueError):
                    parse(recipe)

    def test_curves_are_bounded_and_preserve_custom_end_y(self):
        custom = [[0, .1], [.25, .2], [.5, .7], [1, .9]]
        recipe = parse({"curves": {"red": custom}})
        self.assertEqual(recipe["curves"]["red"], custom)
        recipe["curves"]["red"][0][1] = .2
        self.assertEqual(custom[0][1], .1)
        invalid = ([], [[0, 0]], [[.1, 0], [1, 1]], [[0, 0], [.9, 1]],
                   [[0, 0], [.5, .3], [.5, .7], [1, 1]], [[0, 0], [1, 1.1]],
                   [[0, 0], [1, float("nan")]], [[0, 0], [1, True]],
                   [[i / 16, i / 16] for i in range(17)])
        for curve in invalid:
            with self.subTest(curve=curve):
                with self.assertRaises(ValueError):
                    parse({"curves": {"master": curve}})


class ReviewGradingTests(unittest.TestCase):
    def test_disabled_and_identity_are_exact_passthrough(self):
        source = torch.rand(2, 8, 9, 3)
        self.assertIs(apply(source, None), source)
        self.assertIs(apply(source, {"enabled": False, "exposure": 4, "saturation": 0}), source)
        self.assertIs(apply(source, {"enabled": True}), source)
        self.assertIs(apply(source, {"upscale": {"enabled": True}}), source)

    def test_exposure_is_linear_light_ev_without_accumulation_or_source_mutation(self):
        source = torch.full((1, 1, 1, 3), .5, dtype=torch.float64)
        original = source.clone()
        first = apply(source, {"enabled": True, "exposure": 1})
        torch.testing.assert_close(first, torch.full_like(source, .685836119064369), atol=1.e-10, rtol=0)
        second = apply(source, {"enabled": True, "exposure": -1})
        torch.testing.assert_close(second, torch.full_like(source, .3607802138332792), atol=1.e-10, rtol=0)
        self.assertTrue(torch.equal(source, original))

    def test_levels_gamma_outputs_and_contrast_order(self):
        source = torch.tensor([[[[.25, .4, .6]]]], dtype=torch.float64)
        recipe = {"enabled": True, "levels": {"black": .1, "white": .8, "gamma": 2,
                                               "output_black": .1, "output_white": .9}, "contrast": 1.2}
        expected = ((((source - .1) / .7).sqrt() * .8 + .1 - .5) * 1.2 + .5).clamp(0, 1)
        torch.testing.assert_close(apply(source, recipe), expected)

    def test_saturation_is_rec709_luma_and_white_balance_constants(self):
        source = torch.tensor([[[[.2, .4, .6]]]], dtype=torch.float64)
        grey = (source * source.new_tensor([.2126, .7152, .0722])).sum(-1, keepdim=True)
        torch.testing.assert_close(apply(source, {"enabled": True, "saturation": 0}), grey.expand_as(source))
        half = apply(source, {"enabled": True, "saturation": .5})
        torch.testing.assert_close(half, (source + grey) / 2)
        factors = source.new_tensor([2 ** (.25 + .125), 2 ** (-.125), 2 ** (-.25 + .125)])
        torch.testing.assert_close(apply(source, {"enabled": True, "temperature": 1, "tint": 1}), source * factors)

    def test_master_then_individual_channel_curve(self):
        source = torch.tensor([[[[.25, .5, .75]]]], dtype=torch.float64)
        recipe = {"enabled": True, "curves": {"master": [[0, 0], [.5, .25], [1, 1]],
                                                 "red": [[0, .1], [1, .9]]}}
        expected = source.new_tensor([[[[.2, .25, .625]]]])
        torch.testing.assert_close(apply(source, recipe), expected)

    def test_subprecision_curve_gap_cannot_introduce_nan(self):
        source = torch.tensor([[[[0., .25, 1.]]]], dtype=torch.float16)
        recipe = {"enabled": True, "curves": {"master": [[0, 0], [1.e-50, .1], [1, 1]]}}
        result = apply(source, recipe)
        self.assertTrue(torch.isfinite(result).all())
        self.assertEqual(result[0, 0, 0, 0].item(), 0.)
        self.assertEqual(result[0, 0, 0, 2].item(), 1.)

    def test_alpha_hidden_invalid_and_dtype_device_preserved_in_tiled_batch(self):
        source = torch.rand(2, 515, 517, 4, dtype=torch.float16)
        source[:, :2, :, 3] = 0
        source[:, 2, 0, 0] = float("nan")
        source[:, 3, 0, 1] = float("inf")
        source[:, 4, 0, 2] = 1.5
        result = apply(source, {"enabled": True, "exposure": 1, "saturation": .5})
        self.assertEqual(result.dtype, source.dtype)
        self.assertEqual(result.device, source.device)
        self.assertTrue(torch.equal(result[..., 3:], source[..., 3:]))
        self.assertTrue(torch.equal(result[:, :2], source[:, :2]))
        self.assertTrue(torch.isnan(result[:, 2, 0, 0]).all())
        self.assertTrue(torch.isinf(result[:, 3, 0, 1]).all())
        self.assertTrue(torch.equal(result[:, 4, 0], source[:, 4, 0]))
        self.assertTrue(torch.isfinite(result[:, 5:]).all())
        self.assertGreaterEqual(result[:, 5:, :, :3].min().item(), 0)
        self.assertLessEqual(result[:, 5:, :, :3].max().item(), 1)


if __name__ == "__main__":
    unittest.main()
