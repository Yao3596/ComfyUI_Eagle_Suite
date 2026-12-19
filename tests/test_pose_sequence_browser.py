"""Check real WebGL sequence frames against the workbench's still-image renderer."""

from base64 import b64decode
from io import BytesIO
import json
from zipfile import ZipFile

from PIL import Image

from test_pose_studio_vue_browser import ORIGIN, STUDIO, pose_page


def test_sequence_matches_editor_midpoint_and_restores_unkeyed_edits(pose_page):
    page, _ = pose_page
    page.goto(ORIGIN)
    result = page.evaluate("""async path => {
      const base = document.createElement('base');
      base.href = path;
      document.head.append(base);
      const {createPoseScene, poseKey} = await import(path + 'rig.js');
      const {exportPoseSequence} = await import(path + 'pose-sequence.js');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:320px;height:240px';
      document.body.append(canvas);
      const scene = await createPoseScene(canvas);
      scene.setState({image_size:[129, 173], model:'segments'});
      const initial = scene.getState();
      const end = structuredClone(initial);
      end.angles.head = [0, 30, 0];
      end.camera.roll = 18;
      end.position[0] += .2;
      scene.replaceClip({model:initial.model, duration:1, fps:4, frame:1, keys:[poseKey(initial,0),poseKey(end,4)]});
      scene.seekClip(2);
      const images = {};
      for (const kind of ['white','depth','pose']) {
        const output = document.createElement('canvas');
        scene.renderOutput(kind, output);
        images[kind] = output.toDataURL().split(',')[1];
      }
      scene.seekClip(1);
      scene.setState({camera:{roll:-9}, position:[-.1,0,.2]});
      const before = scene.getState();
      const progress = [];
      const archive = await exportPoseSequence(scene, {step:2,onProgress:value=>progress.push(value)});
      const zip = await new Promise(resolve=>{
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(',')[1]);
        reader.readAsDataURL(archive);
      });
      return {images,zip,progress,before,after:scene.getState()};
    }""", STUDIO)
    assert result['before'] == result['after']
    assert result['progress'] == [{'completed': i, 'total': 3} for i in (1, 2, 3)]
    with ZipFile(BytesIO(b64decode(result['zip']))) as archive:
        assert archive.testzip() is None
        manifest = json.loads(archive.read('manifest.json'))
        assert manifest['fps'] == 2 and manifest['source_fps'] == 4
        assert [frame['source_frame'] for frame in manifest['frames']] == [0, 2, 4]
        for mode, png in result['images'].items():
            with Image.open(BytesIO(archive.read(f'{mode}/frame_00002.png'))) as actual:
                with Image.open(BytesIO(b64decode(png))) as expected:
                    assert actual.size == (129, 173)
                    assert actual.tobytes() == expected.tobytes()
        pose = json.loads(archive.read('eagle/frame_00002.json'))
        assert pose['camera']['roll'] == 9
        assert pose['actor_bbox'] and pose['openpose']['people']
        assert 'keyframes' not in pose and 'shots' not in pose
        motion = json.loads(archive.read('eagle-motion.json'))
        assert motion['schema'] == 'eagle-pose'
        assert motion['keyframes']['segments']['frame'] == 0
        assert len(motion['keyframes']['segments']['keys']) == 2
