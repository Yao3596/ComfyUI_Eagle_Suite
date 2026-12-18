"""Image contracts for the review gate's optional reference color correction."""

import importlib.util
from pathlib import Path
import unittest

import torch


path = Path(__file__).resolve().parents[1] / "eagle_suite" / "review_color_match.py"
spec = importlib.util.spec_from_file_location("review_color_match", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
match_reference_colors = module.match_reference_colors

LUMA = torch.tensor([0.2126, 0.7152, 0.0722])
WARM_CAST = torch.tensor([0.095, -(0.095 * 0.2126 - 0.045 * 0.0722) / 0.7152, -0.045])


def chroma_offset(red, blue):
    green = -(LUMA[0] * red + LUMA[2] * blue) / LUMA[1]
    return torch.stack((red, green, blue), dim=-1)


class ReviewColorMatchTests(unittest.TestCase):
    def setUp(self):
        self.neutral = torch.linspace(.21, .72, 96).reshape(1, 8, 12, 1).expand(-1, -1, -1, 3)
        self.warm = self.neutral + WARM_CAST

    def test_cast_detail_luminance_and_fractional_strength(self):
        neutral = self.neutral
        target = neutral.repeat_interleave(2, dim=2) * .75  # Different exposure and reference size.
        full = match_reference_colors(self.warm, target, 1, "保亮度纠偏")
        half = match_reference_colors(self.warm, target, .5, "保亮度纠偏")
        torch.testing.assert_close(full, neutral)
        torch.testing.assert_close(half, (self.warm + neutral) / 2)
        torch.testing.assert_close(full @ LUMA, self.warm @ LUMA)
        torch.testing.assert_close(self.warm, neutral + WARM_CAST)

    def test_rgba_excludes_invisible_color_and_preserves_hidden_pixels(self):
        alpha = torch.zeros(1, 8, 12, 1)
        alpha[:, :2, :, :] = .7
        source = torch.cat([self.warm, alpha], -1).half()
        reference = torch.cat([self.neutral, alpha], -1)
        source[:, 2:, :, :3] = torch.tensor([.9, .1, .5])
        reference[:, 2:, :, :3] = torch.tensor([0, .9, 1])
        result = match_reference_colors(source, reference, 1, "保亮度纠偏")
        self.assertEqual(result.dtype, source.dtype)
        self.assertEqual(result.shape, source.shape)
        self.assertTrue(torch.equal(result[..., 3], source[..., 3]))
        self.assertTrue(torch.equal(result[:, 2:], source[:, 2:]))
        torch.testing.assert_close(result[:, :2, :, :3].float(), self.neutral[:, :2], atol=.001, rtol=0)

    def test_batch_broadcast_pairs_and_unsupported_passthrough(self):
        pair = torch.cat([self.warm, self.neutral - WARM_CAST])
        shared = match_reference_colors(pair, self.neutral, 1, "保亮度纠偏")
        torch.testing.assert_close(shared, self.neutral.expand_as(shared))
        refs = torch.cat([self.neutral, self.neutral - WARM_CAST])
        torch.testing.assert_close(match_reference_colors(pair, refs, 1, "保亮度纠偏"), refs)
        for reference, strength in [(None, 1), (refs.repeat(2, 1, 1, 1), 1), (refs[..., :1], 1),
                                    (refs.int(), 1), (self.neutral, 0), (self.neutral, float("nan"))]:
            self.assertIs(match_reference_colors(pair, reference, strength), pair)

    def test_limit_large_palette_changes_preserve_gamut_and_ignore_small_outliers(self):
        tinted = self.neutral.clone()
        tinted[:, 0, :4] = torch.tensor([0, 0, 1.])
        torch.testing.assert_close(match_reference_colors(self.neutral, tinted, 1, "保亮度纠偏"), self.neutral)
        source = self.neutral.clone()
        source[:, 0, 0] = torch.tensor([.98, 0, .5])
        source[:, 0, 1] = torch.tensor([.1, 1., .99])
        ref = torch.tensor([.8, .14, .22]).reshape(1, 1, 1, 3)
        result = match_reference_colors(source, ref, 1, "保亮度纠偏")
        self.assertGreater((result - source).abs().max().item(), .02)
        self.assertLessEqual((result - source).abs().max().item(), .13)
        torch.testing.assert_close(result @ LUMA, source @ LUMA)
        self.assertGreaterEqual(result.min().item(), 0)
        self.assertLessEqual(result.max().item(), 1)

    def test_explicit_legacy_method_keeps_prior_cast_correction(self):
        target = self.neutral.repeat_interleave(2, dim=2) * .75
        explicit = match_reference_colors(self.warm, target, .6, method="保亮度纠偏")
        torch.testing.assert_close(explicit, self.warm + (self.neutral - self.warm) * .6)

    def test_reference_alias_changes_luminance_and_matches_lab(self):
        red = torch.linspace(-.09, .09, 12).view(1, 1, 12).expand(1, 8, 12)
        blue = torch.linspace(-.07, .07, 8).view(1, 8, 1).expand_as(red)
        source = self.neutral + chroma_offset(red, blue)
        reference = self.neutral * .85 + chroma_offset(red * 1.65, blue * .7)
        bias_only = match_reference_colors(source, reference, 1, "保亮度纠偏")
        expected = match_reference_colors(source, reference, 1, "Lab 颜色匹配")
        matched = match_reference_colors(source, reference, 1, method="参考色彩匹配")
        partial = match_reference_colors(source, reference, .5, method="参考色彩匹配")

        torch.testing.assert_close(bias_only, source)
        torch.testing.assert_close(matched, expected)
        torch.testing.assert_close(partial, (source + expected) / 2)
        self.assertGreater((matched @ LUMA - source @ LUMA).abs().mean().item(), .03)

    def test_reference_match_preserves_identity_and_rejects_invalid_references(self):
        source = self.warm
        alpha_zero = torch.cat([self.neutral, torch.zeros_like(self.neutral[..., :1])], dim=-1)
        for reference, strength in (
            (source, 1), (None, 1), (source.expand(2, -1, -1, -1), 1), (alpha_zero, 1),
            (self.neutral, 0), (self.neutral, float("nan")),
        ):
            with self.subTest(strength=strength, reference=None if reference is None else reference.shape):
                self.assertIs(match_reference_colors(source, reference, strength, method="参考色彩匹配"), source)

    def test_reference_match_preserves_gamut_and_alpha_for_extreme_changes(self):
        red = torch.linspace(-.09, .09, 12).view(1, 1, 12).expand(1, 8, 12)
        blue = -red
        source_rgb = self.neutral + chroma_offset(red, blue)
        source_rgb[:, 0, 0] = torch.tensor([1., 0., .9])
        source_rgb[:, 0, 1] = torch.tensor([.03, 1., .97])
        alpha = torch.linspace(.15, 1., 96).reshape(1, 8, 12, 1)
        alpha[:, :2, :3] = 0.
        source = torch.cat([source_rgb, alpha], dim=-1)
        reference = (self.neutral + chroma_offset(red * 5 + .25, blue * 4 - .15)).clamp(0., 1.)
        reference[:, 4, 4, 1] = float("nan")
        corrected = match_reference_colors(source, reference, 1, method="参考色彩匹配")

        self.assertTrue(torch.isfinite(corrected).all())
        self.assertTrue(torch.equal(corrected[..., 3:], alpha))
        self.assertTrue(torch.equal(corrected[:, :2, :3], source[:, :2, :3]))
        self.assertGreater((corrected - source).abs().max().item(), .02)
        self.assertGreaterEqual(corrected.min().item(), 0.)
        self.assertLessEqual(corrected.max().item(), 1.)


class FullColorTransferTests(unittest.TestCase):
    def setUp(self):
        ramp = torch.linspace(.15, .55, 256, dtype=torch.float64).reshape(1, 16, 16, 1)
        self.source = torch.cat([ramp, ramp * .85 + .05, ramp * 1.1 + .025], dim=-1)

    def test_rgb_corrects_exposure_and_channel_spread_without_legacy_cap(self):
        source = self.source
        reference = source * torch.tensor([.8, 1.1, .65]) + torch.tensor([.18, .06, .22])
        full = match_reference_colors(source, reference, 1, "RGB 颜色匹配")
        half = match_reference_colors(source, reference, .5, "RGB 颜色匹配")
        torch.testing.assert_close(full, reference, rtol=1.e-6, atol=1.e-7)
        torch.testing.assert_close(half, (source + full) / 2)
        self.assertGreater((full - source).abs().max().item(), .12)
        self.assertIs(match_reference_colors(source, reference, 0, "RGB 颜色匹配"), source)

    def test_lab_transfers_luminance_and_chroma_statistics(self):
        lab = module._rgb_to_lab(self.source)
        target_lab = lab * lab.new_tensor([1.05, .8, 1.2]) + lab.new_tensor([9., 5., -3.])
        reference = module._lab_to_rgb(target_lab)
        self.assertTrue(((reference > 0) & (reference < 1)).all())
        result = match_reference_colors(self.source, reference, 1, "Lab 颜色匹配")
        torch.testing.assert_close(result, reference, rtol=1.e-5, atol=1.e-6)
        result_lab = module._rgb_to_lab(result)
        self.assertGreater((result_lab[..., 0] - lab[..., 0]).mean().item(), 8.)

    def test_lab_roundtrip_and_standard_colors(self):
        rgb = torch.tensor([[1., 1., 1.], [0., 0., 0.], [1., 0., 0.], [.2, .4, .7]], dtype=torch.float64)
        lab = module._rgb_to_lab(rgb)
        torch.testing.assert_close(lab[0], lab.new_tensor([100., 0., 0.]), rtol=0, atol=.0001)
        torch.testing.assert_close(lab[1], lab.new_zeros(3), rtol=0, atol=.0001)
        torch.testing.assert_close(lab[2], lab.new_tensor([53.2408, 80.0925, 67.2032]), rtol=0, atol=.001)
        torch.testing.assert_close(module._lab_to_rgb(lab), rgb, rtol=0, atol=2.e-6)

    def test_histogram_maps_nonlinear_distribution_and_strength(self):
        source = self.source
        reference = source.square() + source.new_tensor([.14, .2, .24])
        full = match_reference_colors(source, reference, 1, "直方图匹配")
        torch.testing.assert_close(full, reference, rtol=0, atol=1.e-6)
        half = match_reference_colors(source, reference, .5, "直方图匹配")
        torch.testing.assert_close(half, (source + reference) / 2, rtol=0, atol=1.e-6)

    def test_white_background_is_not_the_transfer_target(self):
        source = torch.ones((1, 32, 32, 3), dtype=torch.float64)
        source[:, 8:24, 8:24] = self.source
        reference = torch.ones((1, 24, 24, 3), dtype=torch.float64)
        desired = self.source * .65 + .22
        reference[:, 4:20, 4:20] = desired
        for method in ("Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配"):
            result = match_reference_colors(source, reference, 1, method)
            torch.testing.assert_close(result[:, :8], source[:, :8])
            before = (self.source - desired).abs().mean()
            after = (result[:, 8:24, 8:24] - desired).abs().mean()
            self.assertLess(after.item(), before.item() * .1, method)

    def test_new_modes_preserve_dtype_alpha_hidden_invalid_and_pairing(self):
        reference = self.source * .7 + .22
        alpha = torch.ones_like(self.source[..., :1])
        alpha[:, :4] = 0
        source = torch.cat([self.source, alpha], dim=-1).half()
        source[:, :4, :, :3] = .95
        source[:, 4, 0, 0] = float("nan")
        ref = torch.cat([reference, alpha], dim=-1)
        for method in ("Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配"):
            result = match_reference_colors(source, ref, 1, method)
            self.assertEqual(result.dtype, source.dtype)
            self.assertEqual(result.device, source.device)
            self.assertTrue(torch.equal(result[..., 3:], source[..., 3:]))
            self.assertTrue(torch.equal(result[:, :4], source[:, :4]))
            self.assertTrue(torch.isnan(result[:, 4, 0, 0]).all())
            self.assertTrue(torch.isfinite(result[:, 5:]).all())
            self.assertTrue(((result[:, 5:, :, :3] >= 0) & (result[:, 5:, :, :3] <= 1)).all())
            pair = self.source.repeat(2, 1, 1, 1)
            paired_ref = torch.cat([reference, reference * .8], dim=0)
            together = match_reference_colors(pair, paired_ref, 1, method)
            for index in range(2):
                alone = match_reference_colors(pair[index:index + 1], paired_ref[index:index + 1], 1, method)
                torch.testing.assert_close(together[index:index + 1], alone)

    def test_default_is_lab_alias_is_upgraded_and_identity_is_preserved(self):
        self.assertEqual(module.DEFAULT_COLOR_MATCH_METHOD, "Lab 颜色匹配")
        reference = self.source * .6 + .2
        default = match_reference_colors(self.source, reference, 1)
        explicit = match_reference_colors(self.source, reference, 1, "Lab 颜色匹配")
        alias = match_reference_colors(self.source, reference, 1, "参考色彩匹配")
        torch.testing.assert_close(default, explicit)
        torch.testing.assert_close(alias, explicit)
        for method in ("Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配"):
            self.assertIs(match_reference_colors(self.source, self.source, 1, method), self.source)

    def test_bounded_sampling_keeps_high_frequency_color_distribution(self):
        y, x = torch.meshgrid(torch.arange(512), torch.arange(512), indexing="ij")
        checker = ((y + x) % 2).float().unsqueeze(-1).expand(-1, -1, 3)
        sample = module._sample_rgb(checker)
        self.assertLessEqual(len(sample), 256 * 256)
        self.assertAlmostEqual(sample.mean().item(), .5, delta=.02)
        self.assertTrue(torch.equal(sample, module._sample_rgb(checker)))

    def test_flat_channels_use_mean_transfer_without_noise_amplification(self):
        rgb = torch.full((1, 16, 16, 3), .45, dtype=torch.float64)
        lab = module._rgb_to_lab(rgb)
        reference_lab = lab.expand_as(rgb).clone()
        reference_lab[..., 0] += torch.linspace(-4., 4., 256).view(16, 16)
        reference_lab[..., 1] += 12.
        reference = module._lab_to_rgb(reference_lab)
        result = match_reference_colors(rgb, reference, 1, "Lab 颜色匹配")
        self.assertTrue(torch.isfinite(result).all())
        self.assertLess(result.std(dim=(0, 1, 2)).max().item(), 1.e-9)
        torch.testing.assert_close(module._rgb_to_lab(result).mean((0, 1, 2)), reference_lab.mean((0, 1, 2)), rtol=0, atol=.0001)

    def test_shared_white_and_black_backgrounds_have_no_hard_tone_seam(self):
        for white in (True, False):
            source = torch.full((1, 16, 64, 3), float(white))
            ramp = torch.linspace(.95, .999, 64) if white else torch.linspace(.001, .05, 64)
            source[:, 8:] = ramp.view(1, 1, 64, 1)
            reference = torch.full_like(source, float(white))
            reference[:, 8:] = torch.linspace(.3, .5, 64).view(1, 1, 64, 1)
            for method in ("Lab 颜色匹配", "RGB 颜色匹配", "直方图匹配"):
                matched = match_reference_colors(source, reference, 1, method)
                torch.testing.assert_close(matched[:, :8], source[:, :8])
                step = torch.diff(matched[0, 12, :, 0]).abs().max().item()
                self.assertLess(step, .06, (white, method, step))
                halfway = match_reference_colors(source, reference, .5, method)
                torch.testing.assert_close(halfway, (source + matched) / 2)


if __name__ == "__main__":
    unittest.main()
