"""Exercise motion import, non-destructive preview, and sequence export in Chromium."""

from io import BytesIO
import json
from zipfile import ZipFile

from PIL import Image

from test_pose_studio_vue_browser import COMFY_APP, ORIGIN, STUDIO, playwright, pose_page


expect = playwright.expect


def mount(page):
    page.goto(ORIGIN)
    page.wait_for_function("typeof window.mountNode === 'function'")
    pose = {"schema": "eagle-pose", "version": 1, "model": "segments", "angles": {}, "image_size": [128, 160]}
    page.evaluate("raw => window.mountNode(raw)", json.dumps({"pose": pose}))
    get = page.frame_locator("#node-body iframe").locator
    expect(get("[data-action=apply-node]")).to_be_enabled(timeout=20000)
    return get


def motion_file(reverse=False):
    def frame(index):
        lift = (2 - index if reverse else index) / 2
        points = {
            "pelvis": [0, 1, 0], "spine": [0, 1.2, 0], "chest": [0, 1.4, 0],
            "neck": [0, 1.52, 0], "head": [0, 1.68, 0],
            "leftShoulder": [.2, 1.47, 0], "leftElbow": [.46, 1.28 + .34 * lift, .06],
            "leftWrist": [.59, 1.05 + .8 * lift, .17],
            "rightShoulder": [-.2, 1.47, 0], "rightElbow": [-.27, 1.2, -.02], "rightWrist": [-.32, .97, .12],
        }
        for side, x in [("left", .1), ("right", -.1)]:
            points.update({side + "Hip": [x, .94, 0], side + "Knee": [x, .51, .04],
                           side + "Ankle": [x, .09, 0], side + "Toe": [x, .02, .17]})
        return {"time": index / 4, "pose": {"coordinate_system": "world", "points": points}}

    data = {"schema": "eagle-motion", "version": 1, "fps": 4, "duration": .5,
            "frames": [frame(i) for i in range(3)]}
    return {"name": "lower.json" if reverse else "raise.json", "mimeType": "application/json",
            "buffer": json.dumps(data).encode()}


def load_json(get, *, reverse=False):
    get("[data-action=open-mocap]").click()
    expect(get("#motion-auto")).to_be_checked()
    get("#motion-file").set_input_files(motion_file(reverse))
    get("[data-action=load-motion]").click()


def clip(get):
    get("[data-action=outputs]").click()
    get("[data-output=json]").click()
    expect(get("#output-data")).to_be_visible()
    pose = json.loads(get("#output-data").input_value())
    get("[data-action=close-output]").click()
    return pose["keyframes"][pose["model"]]


def test_json_bakes_on_empty_timeline_and_cancel_preserves_existing_keys(pose_page):
    page, _ = pose_page
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    get = mount(page)
    load_json(get)
    expect(get("#key-timeline")).to_be_visible(timeout=20000)
    expect(get("#key-marks button").nth(1)).to_be_visible()
    expect(get("#motion-controls")).to_be_hidden()
    first = clip(get)
    assert first["keys"][0]["frame"] == 0
    assert first["keys"][-1]["frame"] == round(first["duration"] * first["fps"])
    assert first["keys"][0]["angles"]["leftShoulder"] != first["keys"][-1]["angles"]["leftShoulder"]

    load_json(get, reverse=True)
    expect(get("#motion-controls")).to_be_visible(timeout=20000)
    expect(get("#replace-dialog")).to_be_hidden()
    get("#motion-time").press("End")
    get("#motion-controls [data-action=bake-motion]").click()
    expect(get("#replace-dialog")).to_be_visible()
    get("#replace-dialog [data-action=close-replace]").click()
    expect(get("#replace-dialog")).to_be_hidden()
    if get("#motion-controls").is_visible():
        get("#motion-controls [data-action=close-motion]").click()
    expect(get("#key-timeline")).to_be_visible()
    assert clip(get) == first
    assert not errors


def test_imported_keys_export_real_png_frames_and_reloadable_motion(pose_page):
    page, _ = pose_page
    get = mount(page)
    load_json(get)
    expect(get("#key-timeline")).to_be_visible(timeout=20000)
    get("#key-next").click()
    selected = get("#key-frame").input_value()
    assert int(selected) > 0
    get("[data-action=export-sequence]").click()
    with page.expect_download(timeout=60000) as event:
        get("[data-action=save-sequence]").click()
    with ZipFile(event.value.path()) as archive:
        assert archive.testzip() is None
        manifest = json.loads(archive.read("manifest.json"))
        assert manifest["schema"] == "eagle-pose-sequence"
        assert manifest["count"] == len(manifest["frames"]) >= 2
        assert manifest["image_size"] == [128, 160]
        motion = json.loads(archive.read(manifest["motion"]))
        assert motion["schema"] == "eagle-pose"
        keys = motion["keyframes"][manifest["model"]]["keys"]
        assert len(keys) >= 2
        assert keys[0]["angles"]["leftShoulder"] != keys[-1]["angles"]["leftShoulder"]
        assert manifest["modes"]
        for frame in manifest["frames"]:
            assert json.loads(archive.read(frame["assets"]["eagle"]))["schema"] == "eagle-pose"
            for mode in manifest["modes"]:
                with Image.open(BytesIO(archive.read(frame["assets"][mode]))) as png:
                    assert png.format == "PNG" and png.size == (128, 160)
                    png.verify()
    expect(get("#key-frame")).to_have_value(selected)
    page.evaluate("raw => window.mountNode(raw)", json.dumps({"pose": motion}))
    expect(get("[data-action=apply-node]")).to_be_enabled(timeout=20000)
    assert clip(get)["keys"] == keys


def mock_batch(page):
    # Keep the real Vue bridge, graph slicing, prompt/history polling, Blob
    # splitting and cross-frame messaging. Only the ComfyUI server is simulated.
    app = COMFY_APP + """
    app.graphToPrompt = async () => ({output: {
      1: {class_type:'EaglePoseStudio',inputs:{reference_image:['2',0]}},
      2: {class_type:'ImageBatch',inputs:{}},
      3: {class_type:'SaveImage',inputs:{images:['2',0]}},
    }});
    window.connectBatch = () => {
      const source = {id: 2, type: 'ImageBatch'};
      const node = window.poseNode;
      node.graph.getNodeById = id => Number(id) === 2 ? source : node;
      node.graph.getLink = () => ({origin_id:2,origin_slot:0});
      node.inputs.find(i=>i.name==='reference_image').link = 10;
      node.onConnectionsChange(1, 0, true);
    };
    """
    page.route(ORIGIN + "/scripts/app.js", lambda route: route.fulfill(body=app, content_type="text/javascript"))
    data, ends = BytesIO(), []
    for red in (30, 85, 140, 195):
        Image.new("RGB", (80, 96), color=(red, 40, 30)).save(data, "JPEG")
        ends.append(data.tell())
    item = {"filename": "eagle_pose_preview.bin", "type": "temp", "fps": 4, "ends": ends}
    job = {"status": {"completed": True}, "outputs": {"eagle_pose_reference": {"pose_media": [item]}}}
    requests, detections = [], []

    def queue(route):
        requests.append(route.request.post_data_json)
        route.fulfill(json={"prompt_id": "batch"})

    def detect(route):
        with Image.open(BytesIO(route.request.post_data_buffer)) as image:
            detections.append(image.convert("RGB").getpixel((1, 1))[0])
        poses = json.loads(motion_file()["buffer"])["frames"]
        pose = poses[min(len(detections) - 1, 2)]["pose"]
        route.fulfill(json={"provider": "Fixture", "pose": pose})

    page.route(ORIGIN + "/api/prompt", queue)
    page.route(ORIGIN + "/api/history/batch", lambda route: route.fulfill(json={"batch": job}))
    page.route(ORIGIN + "/api/view?*", lambda route: route.fulfill(body=data.getvalue(), content_type="application/octet-stream"))
    models = {name: {"available": True, "detail": "Fixture"} for name in ("mediapipe", "wholebody")}
    page.route(ORIGIN + STUDIO + "api/models/status", lambda route: route.fulfill(json={"models": models}))
    page.route(ORIGIN + STUDIO + "api/models/*/detect", detect)
    return requests, detections


def test_connected_image_batch_reaches_mocap_and_only_runs_upstream(pose_page):
    page, _ = pose_page
    requests, detections = mock_batch(page)
    get = mount(page)
    page.evaluate("window.connectBatch()")
    get("[data-action=detect-connected]").click()
    expect(get("#mocap-dialog")).to_be_visible(timeout=15000)
    expect(get("[data-action=load-motion]")).to_be_enabled(timeout=15000)
    get("[data-action=load-motion]").click()
    expect(get("#key-timeline")).to_be_visible(timeout=20000)
    expect(get("#key-marks button").nth(1)).to_be_visible()
    assert len(requests) == 1
    assert set(requests[0]["prompt"]) == {"2", "eagle_pose_reference"}
    assert requests[0]["partial_execution_targets"] == ["eagle_pose_reference"]
    assert requests[0]["prompt"]["eagle_pose_reference"]["class_type"] == "EaglePosePreviewMedia"
    assert len(detections) >= 2
    assert detections == sorted(detections) and detections[0] != detections[-1]
