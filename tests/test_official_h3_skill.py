import hashlib
import importlib.util
import json
import os
import pathlib
import sys
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

from aiohttp import web
from aiohttp.test_utils import TestServer


REPO = pathlib.Path(__file__).resolve().parents[1]
COMFY_ROOT = os.environ.get("COMFYUI_ROOT")
if COMFY_ROOT:
    sys.path.insert(0, str(pathlib.Path(COMFY_ROOT).expanduser()))
SPEC = importlib.util.spec_from_file_location(
    "eagle_suite_official_h3_test_package",
    REPO / "__init__.py",
    submodule_search_locations=[str(REPO)],
)
PACKAGE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = PACKAGE
SPEC.loader.exec_module(PACKAGE)

from eagle_suite_official_h3_test_package.eagle_suite import route_registry
from eagle_suite_official_h3_test_package.eagle_suite.h3_director_node import (
    _OFFICIAL_H3_SKILL_REF,
    _filter_director_skill_for_task,
    _unique_director_skill_layer,
)
from eagle_suite_official_h3_test_package.nodes import prompt_presets


OFFICIAL_ID = "official-minimax-h3-prompt-writing"
INSTALL_ROUTE = "/eaglePromptPresets/director_skills/install_official_h3"
FIXTURE_COMMIT = "a" * 40
DOCUMENTS = {
    "SKILL.md": b"---\nname: fixture\n---\n# Fixture skill\n",
    "references/base-en.txt": b"# Fixture Base guide\n\n---\n\nBase details.\n",
    "references/ref-en.txt": b"# Fixture Ref2VA guide\n\nReference details.\n",
}


class JsonRequest:
    def __init__(self, payload):
        self.payload = payload

    async def text(self):
        return json.dumps(self.payload)


class OfficialH3SkillTests(unittest.IsolatedAsyncioTestCase):
    async def test_selected_official_reference_resolves_only_the_matching_guide(self):
        shared = "## Example\n\n> id: same-skill | tasks: shots\n\n"
        marker = "\n\n---\n\n" + _OFFICIAL_H3_SKILL_REF
        # Connected skills now take precedence over the embedded draft.
        seen = set()
        selected = _unique_director_skill_layer(shared + "updated draft" + marker, seen)
        self.assertEqual("", _unique_director_skill_layer(shared + "older draft" + marker, seen))
        self.assertEqual(1, selected.count(_OFFICIAL_H3_SKILL_REF))
        self.assertNotIn("older draft", selected)
        documents = {name: value.decode() for name, value in DOCUMENTS.items()}
        with mock.patch.object(prompt_presets, "_load_official_h3_documents", return_value=documents) as load:
            self.assertEqual("", _filter_director_skill_for_task(selected, "script"))
            load.assert_not_called()
            output = _filter_director_skill_for_task(selected, "shots", "r2v")
            self.assertIn("updated draft", output)
            self.assertIn("Reference details.", output)
            self.assertNotIn("Base details.", output)
            self.assertIn("Base details.", _filter_director_skill_for_task(selected, "shots", "i2v"))

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = pathlib.Path(directory.name)
        self.user_data = self.root / "user-data"
        self.user_library = self.root / "director_skills.json"
        self.config = self.root / "config.json"
        self.user_skill = {"id": "my-skill", "name": "My skill", "content": "Custom content."}
        self.user_library.write_text(json.dumps({"my-skill": self.user_skill}), encoding="utf-8")
        self.original_library = self.user_library.read_bytes()
        patcher = mock.patch.multiple(
            prompt_presets,
            PERSISTENT_DATA_DIR=self.user_data,
            CONFIG_FILE=self.config,
            DIRECTOR_SKILLS_DEFAULT_DIR=self.root,
            DIRECTOR_SKILLS_FILE=self.user_library,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

    async def library(self):
        response = await prompt_presets.get_director_skills(None)
        self.assertEqual(200, response.status)
        return json.loads(response.body)

    async def test_reads_work_through_read_only_and_path_only_legacy_dispatch(self):
        by_method = {(method, path): handler for method, path, handler in route_registry._route_handlers}
        # Some running hosts retain a single handler per URL when two methods share it.
        by_path = {path: handler for _, path, handler in route_registry._route_handlers}
        for path, dedicated in (
            ("/eaglePromptPresets/director_skills", "/eaglePromptPresets/director_skills/list"),
            ("/eaglePromptPresets/config", "/eaglePromptPresets/config/read"),
        ):
            request = SimpleNamespace(method="GET")
            legacy = await by_path[path](request)
            self.assertEqual(200, legacy.status, legacy.text)
            self.assertIn(("GET", dedicated), by_method)
            self.assertNotIn(("POST", dedicated), by_method)
            direct = await by_method["GET", dedicated](request)
            self.assertEqual(json.loads(legacy.body), json.loads(direct.body))
        self.assertEqual(self.original_library, self.user_library.read_bytes())

    async def test_missing_or_unreadable_vault_uses_and_saves_to_local_library(self):
        vault = self.root / "vault"
        vault.mkdir()
        vault_library = vault / "skills.md"
        self.config.write_text(json.dumps({
            "director_skills": {"source": "obsidian"},
            "obsidian": {"vault_path": str(vault), "director_skills_folder": " ", "director_skills_file": "skills.md"},
        }), encoding="utf-8")

        missing = await self.library()
        self.assertEqual("eagle", missing["effective_source"])
        self.assertFalse(vault_library.exists())

        invalid = b"\xff\xfe\xff"
        vault_library.write_bytes(invalid)
        offline = await self.library()
        self.assertEqual("obsidian", offline["configured_source"])
        self.assertEqual("eagle", offline["effective_source"])
        self.assertEqual(str(self.user_library), offline["storage_path"])
        self.assertIn(self.user_skill, offline["data"])
        self.assertEqual(self.original_library, self.user_library.read_bytes())

        skill = {"id": "saved-offline", "name": "Saved offline", "content": "Local draft."}
        saved = await prompt_presets.save_director_skill(JsonRequest({"skill": skill}))
        self.assertEqual(200, saved.status, saved.text)
        self.assertEqual(invalid, vault_library.read_bytes())
        local = json.loads(self.user_library.read_text(encoding="utf-8"))
        self.assertEqual(self.user_skill, local["my-skill"])
        self.assertEqual("Local draft.", local["saved-offline"]["content"])

    async def test_intentionally_empty_connected_vault_remains_authoritative(self):
        vault = self.root / "vault"
        vault.mkdir()
        vault_library = vault / "skills.md"
        vault_library.write_text(prompt_presets._director_skills_to_markdown({}), encoding="utf-8")
        self.config.write_text(json.dumps({
            "director_skills": {"source": "obsidian"},
            "obsidian": {"vault_path": str(vault), "director_skills_folder": " ", "director_skills_file": "skills.md"},
        }), encoding="utf-8")

        library = await self.library()
        self.assertEqual("obsidian", library["effective_source"])
        self.assertEqual([OFFICIAL_ID], [skill["id"] for skill in library["data"]])
        self.assertEqual(self.original_library, self.user_library.read_bytes())

    async def test_official_entry_is_visible_with_each_storage_source_before_install(self):
        vault = self.root / "vault"
        vault.mkdir()
        (vault / "skills.md").write_text(
            prompt_presets._director_skills_to_markdown({"my-skill": self.user_skill}),
            encoding="utf-8",
        )
        for source in ("eagle", "custom", "obsidian"):
            with self.subTest(source=source):
                self.config.write_text(json.dumps({
                    "director_skills": {"source": source, "custom_path": str(self.user_library)},
                    "obsidian": {"vault_path": str(vault), "director_skills_folder": " ",
                                 "director_skills_file": "skills.md"},
                }), encoding="utf-8")
                library = await self.library()
                self.assertEqual(source, library["effective_source"])
                by_id = {skill["id"]: skill for skill in library["data"]}
                self.assertEqual({"my-skill", OFFICIAL_ID}, set(by_id))
                official = by_id[OFFICIAL_ID]
                self.assertTrue(official["read_only"])
                self.assertFalse(official["available"])
                self.assertEqual("", official["content"])
                self.assertTrue(official["source_url"].startswith("https://github.com/MiniMax-AI/MiniMax-H3/"))
        self.assertEqual(self.original_library, self.user_library.read_bytes())

    async def test_normal_save_and_delete_cannot_replace_the_official_entry(self):
        custom = {"id": OFFICIAL_ID, "name": "Replacement", "content": "Modified."}
        save = await prompt_presets.save_director_skill(JsonRequest({"skill": custom}))
        delete = await prompt_presets.delete_director_skill(JsonRequest({"id": OFFICIAL_ID}))
        self.assertEqual(403, save.status)
        self.assertEqual(403, delete.status)
        self.assertEqual(self.original_library, self.user_library.read_bytes())

    async def test_install_verifies_all_documents_and_uses_the_local_copy_afterward(self):
        installer = next((handler for method, path, handler in route_registry._route_handlers
                          if method == "POST" and path == INSTALL_ROUTE), None)
        self.assertIsNotNone(installer, "The official H3 download endpoint is missing")

        upstream_documents = {**DOCUMENTS, "references/ref-en.txt": DOCUMENTS["references/ref-en.txt"].upper()}

        async def read_document(request):
            if request.query.get("ref") != FIXTURE_COMMIT:
                raise web.HTTPBadRequest()
            if request.headers.get("Accept") != "application/vnd.github.raw+json":
                raise web.HTTPNotAcceptable()
            return web.Response(body=upstream_documents[request.match_info["filename"]])

        upstream_app = web.Application()
        upstream_app.router.add_get("/{filename:.+}", read_document)
        expected_files = {name: (len(raw), hashlib.sha256(raw).hexdigest()) for name, raw in DOCUMENTS.items()}
        async with TestServer(upstream_app) as upstream:
            with mock.patch.multiple(
                prompt_presets,
                _OFFICIAL_H3_CONTENTS_API=str(upstream.make_url("/")),
                _OFFICIAL_H3_COMMIT=FIXTURE_COMMIT,
                _OFFICIAL_H3_FILES=expected_files,
            ):
                failed = await installer(None)
                self.assertEqual(502, failed.status)
                self.assertFalse(self.user_data.exists())

                upstream_documents.update(DOCUMENTS)
                installed = await installer(None)
                self.assertEqual(200, installed.status, installed.text)
                await upstream.close()
                cached = await installer(None)
                self.assertEqual(200, cached.status, cached.text)
                self.assertEqual(json.loads(installed.body), json.loads(cached.body))
                library = await self.library()

        official = next(skill for skill in library["data"] if skill["id"] == OFFICIAL_ID)
        self.assertEqual(official, json.loads(installed.body)["data"])
        self.assertTrue(official["available"])
        cache = self.user_data / "official_skills" / "h3-prompt-writing" / FIXTURE_COMMIT
        for filename, expected in DOCUMENTS.items():
            self.assertEqual(expected, (cache / filename).read_bytes())
            self.assertIn(expected.decode(), official["content"])
        self.assertEqual(self.original_library, self.user_library.read_bytes())

        compiled = "## Fixture\n\n> category: h3_prompt_writing | tasks: shots\n\n" + official["runtime_content"]
        self.assertIn("Base details.", _filter_director_skill_for_task(compiled, "shots"))
        self.assertIn("Reference details.", _filter_director_skill_for_task(compiled, "shots"))
        self.assertEqual("", _filter_director_skill_for_task(compiled, "script"))
