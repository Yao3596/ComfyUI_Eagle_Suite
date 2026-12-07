# Eagle adult figure

Eagle builds `eagle-human-adult-v1.bin.gz` directly from MakeHuman Community source assets under [CC0 1.0 Universal](https://creativecommons.org/publicdomain/zero/1.0/legalcode). The full dedication is in `eagle-human-adult-v1.CC0-1.0.md`.

- The 19,158-vertex mesh and original morph targets come from MakeHuman. [Base mesh](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/3dobjs/base.obj) · [Target files](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets) · [Asset license](https://github.com/makehumancommunity/makehuman/blob/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/LICENSE.ASSETS.md)
- The 53-bone game-engine skeleton and its vertex weights come from MakeHuman for Blender (MPFB). [Rig definition](https://github.com/makehumancommunity/mpfb2/blob/d9648f3257a0b9712281d466245f30d656250154/src/mpfb/data/rigs/standard/rig.game_engine.json) · [Skin weights](https://github.com/makehumancommunity/mpfb2/blob/d9648f3257a0b9712281d466245f30d656250154/src/mpfb/data/rigs/standard/weights.game_engine.json) · [Asset license](https://github.com/makehumancommunity/mpfb2/blob/d9648f3257a0b9712281d466245f30d656250154/LICENSE.ASSETS.md)

The neutral adult shapes average three original MakeHuman population targets equally. The asset stores adult weight, muscle, height, and female chest shape as quantized deltas. The chest controls use the original size, vertical position, and distance target pairs. The roundness pair combines the inverse pointiness targets with vertical volume adjustments. The size targets retain their full displacement and carry the original slider range scale for saved poses. The skin retains the four strongest weights per vertex. The rendered surface includes the body, eyes, teeth, and tongue. Feature landmarks are derived from the underlying geometry and follow changes to either adult figure.

Male detail targets cover abdominal tone, pectorals, back, arms, and legs. The arm and leg pairs combine the corresponding upper and lower components on both sides. The stomach tone target contributes gentle abdominal retraction. Eagle creates the visible abdominal muscle relief in the editor using localized mesh deformation. [Torso targets](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/torso) · [Abdomen targets](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/stomach) · [Limb targets](https://github.com/makehumancommunity/makehuman/tree/a8bc2d54ff0ac92e78ff71431b1023eda42bf482/makehuman/data/targets/armslegs)

Rebuild with Python and NumPy. The fetch option downloads the pinned source files into the supplied directory.

```sh
python scripts/build_eagle_adult_figure.py --source-cache makehuman-source --fetch
```

Eagle asset SHA-256 `b95c1eb6cf00f99d0c82b98814aa3879ec18a6c59d2dcd56781dc7f11601c2b6`.
