"""Actual route/draw/output behavior, with no network, model or real database."""
import asyncio
import copy
from collections import OrderedDict
import json
from types import SimpleNamespace

import pytest

from test_danbooru_auto_workflow import search_module


GROUPS = dict(outfit=True, expression=True, pose=True, interaction=False,
              world=True, camera=True, visual=True, adult=False)


def controls(**changes):
    return dict(gacha_controls_version=2, gacha_groups=dict(GROUPS),
                gacha_character_mode='fixed',
                gacha_character_groups=dict(identity=False, body=False, hair=True, face=True),
                gacha_history_id='workflow-a', node_id='71', gacha_avoid_duplicates=False,
                gacha_seed=0, gacha_min_post_count=0, **changes)


def row(tag, facet, **fields):
    return dict(tag=tag, category='general', rating='safe', nsfw=0,
                facets=[facet], post_count=10000, **fields)


@pytest.fixture
def search(monkeypatch, tmp_path):
    search = search_module()
    monkeypatch.setattr(search, 'load_settings', lambda: copy.deepcopy(search.DEFAULT_SETTINGS))
    monkeypatch.setattr(search, '_gacha_buckets', None)
    monkeypatch.setattr(search, '_gacha_v2_catalog', None)
    monkeypatch.setattr(search._gacha_policy, '_history', OrderedDict())
    monkeypatch.setattr(search, 'LIBRARY_PATH', str(tmp_path / 'tags.sqlite3'))
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('black_hair', 'hair.color'), row('blonde_hair', 'hair.color'),
        row('blue_eyes', 'face.eyes'), row('green_eyes', 'face.eyes'),
        row('long_hair', 'hair.length'), row('short_hair', 'hair.length'),
        row('sitting', 'pose.posture'), row('standing', 'pose.posture'),
        row('school_uniform', 'clothing.set'), row('smile', 'expression.emotion'),
        row('looking_at_viewer', 'pose.gaze'), row('holding_cup', 'action.holding'),
        row('cup', 'scene.object'), row('bedroom', 'scene.place'),
        row('full_body', 'camera.framing'), row('sunlight', 'lighting.source'),
    ])
    return search


def names(card):
    return {item['tag'] for item in card['tags']}


def test_disabled_groups_filter_draw_and_ignore_hidden_legacy_quotas(search):
    data = controls()
    data.update(gacha_groups={**GROUPS, 'outfit': False, 'expression': False},
                gacha_allocation_mode='exact', gacha_category_counts={'outfit': 5},
                gacha_facet_counts={'clothing.set': 8},
                gacha_facet_modes={'pose.posture': 'off'})
    card = search._database_gacha('black_hair', 0, constraints=data)
    assert names(card) & {'sitting', 'standing'}
    assert not names(card) & {'school_uniform', 'looking_at_viewer', 'smile', 'cup', 'holding_cup'}
    assert not names(card) & {'black_hair', 'blonde_hair', 'blue_eyes', 'green_eyes', 'long_hair', 'short_hair'}


def test_seed_zero_is_reproducible_despite_other_nodes(search):
    first = search._database_gacha('', 0, constraints=controls())
    search._database_gacha('', 77, constraints={**controls(), 'node_id': 'other'})
    again = search._database_gacha('', 0, constraints=controls())
    assert first['tags'] == again['tags']


def test_vary_replaces_only_generated_slots_and_returns_old_canonical_tags(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('blonde_hair', 'hair.color')])
    card = search._database_gacha('black_hair, long_hair, blue_eyes', 0,
                                  constraints={**controls(), 'gacha_character_mode': 'vary'})
    assert names(card) == {'blonde_hair'}
    assert card['replaced_tags'] == ['black_hair']
    assert card['tags'][0]['trait_slot'] == 'hair.color'


def test_pinned_trait_blocks_conflicting_generation_but_not_other_manual_tags(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('blonde_hair', 'hair.color'), row('smile', 'expression.emotion')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {'tag': 'black_hair', 'pinned': True}, {'tag': 'artist_custom', 'source': 'manual'}]}
    card = search._database_gacha('black_hair', 0, constraints=data)
    assert names(card) == {'smile'}
    assert card['replaced_tags'] == []


@pytest.mark.parametrize('provider', ['rules', 'gallery', 'danbooru_random', 'api_profile', 'connected_model'])
def test_every_provider_passes_final_switch_and_trait_gate(search, monkeypatch, provider):
    raw = {'name': 'fixture', 'tags': [row('cup', 'scene.object'), row('black_hair', 'hair.color'),
                                   row('sitting', 'pose.posture')], 'provider': provider}
    for name in ('_rule_gacha', '_gallery_gacha', '_danbooru_random_gacha', '_llm_gacha', '_connected_model_gacha'):
        monkeypatch.setattr(search, name, lambda *_, **__: copy.deepcopy(raw))
    monkeypatch.setattr(search, 'load_settings', lambda: {**search.DEFAULT_SETTINGS, 'enable_model_calls': True})
    data = {**controls(), 'provider': provider, 'gacha_provider': provider, 'character_tags': 'blue_eyes'}
    if provider == 'connected_model':
        output = search.DanbooruVueSearchNode().execute(json.dumps({**data, 'auto_gacha': True}),
            enable_language_model=True, local_model={})
        assert 'cup' not in output['result'][1]
        assert 'black hair' not in output['result'][1]
        assert 'sitting' in output['result'][1]
    else:
        async def payload(): return data
        response = asyncio.run(search.route_gacha(SimpleNamespace(json=payload)))
        card = json.loads(response.text)
        assert card['success'], card
        assert names(card) == {'sitting'}


def test_execute_replaces_external_manual_reverse_and_image_traits(search, monkeypatch):
    monkeypatch.setattr(search, '_run_reverse_inference', lambda *_, **__: {
        'ok': True, 'tags': [{'tag': 'black_hair'}, {'tag': 'blue_eyes'}]})
    data = {**controls(), 'gacha_character_mode': 'vary', 'reverse_enabled': True,
        'selected_tags': [{'tag': 'blonde_hair', 'facets': ['hair.color'], 'trait_slot': 'hair.color', 'source': 'gacha_database'},
                          {'tag': 'black_hair', 'source': 'manual'}, {'tag': 'artist_custom', 'source': 'manual'}],
        'selections': [{'tags': ['black_hair', 'long_hair', 'blue_eyes']}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='black_hair, blue_eyes')['result'][1]
    assert 'black hair' not in result
    assert all(tag in result for tag in ['blonde hair', 'long hair', 'blue eyes', 'artist custom'])


def test_execute_fixed_freezes_saved_traits_over_original_external(search):
    data = {**controls(), 'selected_tags': [
        {'tag': 'blonde_hair', 'facets': ['hair.color'], 'source': 'gacha_database'},
        {'tag': 'artist_custom', 'source': 'manual'}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='black_hair')['result'][1]
    assert 'blonde hair' in result
    assert 'black hair' not in result and 'artist custom' in result


def test_character_history_is_per_node_and_pose_does_not_make_a_new_character(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('blonde_hair', 'hair.color'), row('sitting', 'pose.posture'), row('standing', 'pose.posture')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'gacha_avoid_duplicates': True,
            'gacha_history_id': 'history-test'}
    first = search._database_gacha('black_hair', 0, constraints=data)
    second = search._database_gacha('black_hair', 0, constraints=data)
    assert 'blonde_hair' in names(first)
    assert second.get('warning'), 'same character with another pose must report exhausted character combinations'
    isolated = search._database_gacha('black_hair', 0, constraints={**data, 'node_id': 'different'})
    assert isolated['tags'] == first['tags']
    assert not isolated.get('warning')


def test_constraints_keep_holding_content_and_glob_filtering(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('holding_cup', 'action.holding'), row('holding_sword', 'action.holding'),
        {**row('sex', 'action.intimate'), 'rating': 'explicit'}, row('standing', 'pose.posture')])
    data = {**controls(), 'gacha_groups': {**GROUPS, 'interaction': True, 'adult': True},
            'gacha_holding_mode': 'daily', 'gacha_content_level': 2, 'gacha_excluded_tags': 'stand*'}
    assert names(search._database_gacha('', 0, constraints=data)) == {'holding_cup'}


def test_v2_schema_cache_round_trip_redacts_credentials(search):
    data = {**controls(), 'gacha_character_mode': 'vary', 'gacha_api_key': 'SECRET'}
    async def payload(): return data
    asyncio.run(search.route_post_cache(SimpleNamespace(json=payload)))
    result = json.loads(asyncio.run(search.route_get_cache(SimpleNamespace(query={'node_id': '71'}))).text)
    for key in ('gacha_controls_version', 'gacha_groups', 'gacha_character_mode', 'gacha_character_groups', 'gacha_history_id'):
        assert result.get(key) == data[key]
    assert 'SECRET' not in json.dumps(result)


def test_v2_rules_seed_zero_does_not_rotate_from_other_draws(search):
    first = search._draw_gacha_v2('rules', '', 0, controls())
    search._draw_gacha_v2('rules', '', 55, {**controls(), 'node_id': 'other'})
    again = search._draw_gacha_v2('rules', '', 0, controls())
    assert first['tags'] == again['tags']


def test_actual_gallery_can_vary_character_without_reintroducing_disabled_props(search):
    data = {**controls(), 'gacha_character_mode': 'vary'}
    card = search._draw_gacha_v2('gallery', 'black_hair', 0, data, [
        {'tags': ['blonde_hair', 'cup', 'sitting'], 'tag_groups': {}}])
    assert 'blonde_hair' in names(card)
    assert 'cup' not in names(card)


def test_exact_literal_glob_tag_does_not_exclude_other_tags(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('smile[wide]', 'expression.emotion'), row('smilew', 'expression.emotion'), row('holding_cup', 'action.holding')])
    data = {**controls(), 'gacha_excluded_tags': 'smile[[]wide[]]'}
    assert names(search._database_gacha('', 0, constraints=data)) == {'smilew'}


def test_selected_real_question_mark_tag_uses_literal_fnmatch_escaping(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('???', 'expression.emotion'), row('smile', 'expression.emotion'), row('black_hair', 'hair.color')])
    data = {**controls(), 'gacha_excluded_tags': '[?][?][?]', 'gacha_character_mode': 'vary'}
    assert names(search._database_gacha('', 0, constraints=data)) == {'smile', 'black_hair'}


def test_history_is_bounded_by_node_and_recent_combinations(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('standing', 'pose.posture')])
    data = {**controls(), 'gacha_avoid_duplicates': True, 'gacha_history_id': 'bound-test'}
    for index in range(130):
        search._database_gacha('', 0, constraints={**data, 'node_id': str(index)})
    assert len(search._gacha_policy._history) == 128
    for index in range(40):
        search._database_gacha('', 0, constraints=data)
    assert len(search._gacha_policy._history[('bound-test', '71')]) == 32


def test_saved_trait_slot_metadata_replaces_old_trait_even_without_facet_list(search):
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {'tag': 'custom_braids', 'trait_slot': 'hair.style', 'source': 'gacha_v2', 'rating': 'safe'}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='ponytail, black_hair')['result'][1]
    assert 'ponytail' not in result and 'custom braids' in result and 'black hair' in result


def test_v2_execute_never_calls_provider_model_when_node_model_switch_is_off(search, monkeypatch):
    calls = []
    monkeypatch.setattr(search, 'load_settings', lambda: {**search.DEFAULT_SETTINGS, 'enable_model_calls': True})
    monkeypatch.setattr(search, '_llm_gacha', lambda *_, **__: calls.append('model') or {'tags': []})
    data = {**controls(), 'auto_gacha': True, 'gacha_provider': 'api_profile'}
    search.DanbooruVueSearchNode().execute(json.dumps(data), enable_language_model=False)
    assert calls == []


def test_connected_clip_failure_still_propagates_without_fabricated_draw(search, monkeypatch):
    monkeypatch.setattr(search, 'load_settings', lambda: {**search.DEFAULT_SETTINGS, 'enable_model_calls': True})
    def fail(*_, **__): raise RuntimeError('clip contract failure')
    monkeypatch.setattr(search, '_connected_model_gacha', fail)
    with pytest.raises(RuntimeError, match='clip contract failure'):
        search.DanbooruVueSearchNode().execute(json.dumps({**controls(), 'auto_gacha': True}),
            enable_language_model=True, clip=object())


def test_auto_draw_preserves_user_pinned_tags_even_if_original_source_was_gacha(search):
    data = {**controls(), 'auto_gacha': True, 'gacha_character_mode': 'vary', 'selected_tags': [
        {**row('black_hair', 'hair.color'), 'source': 'gacha_database', 'pinned': True}]}
    output = search.DanbooruVueSearchNode().execute(json.dumps(data))['result'][1]
    assert 'black hair' in output and 'blonde hair' not in output


def test_online_provider_records_one_history_draw_and_obeys_all_groups(search, monkeypatch):
    monkeypatch.setattr(search, '_fetch_posts', lambda *_, **__: [
        {'id': 7, 'tag_string_general': 'sitting cup blonde_hair', 'rating': 'g'}])
    monkeypatch.setattr(search, '_load_tag_translations', lambda: {})
    data = {**controls(), 'gacha_avoid_duplicates': True, 'gacha_history_id': 'online-single-history',
            'gacha_character_mode': 'vary'}
    card = search._draw_gacha_v2('danbooru_random', 'black_hair', 0, data)
    assert not card.get('warning')
    assert 'cup' not in names(card)
    assert len(search._gacha_policy._history[('online-single-history', '71')]) == 1


def test_multifacet_trait_keeps_one_consistent_replacement_and_unrelated_pin(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        {**row('braided_blonde', 'hair.color'), 'facets': ['hair.color', 'hair.style']},
        row('ponytail', 'hair.style')])
    data = {**controls(), 'gacha_character_mode': 'vary',
            'selected_tags': [{'tag': 'blue_eyes', 'pinned': True}]}
    card = search._database_gacha('black_hair, ponytail, long_hair, blue_eyes', 0, constraints=data)
    assert names(card) == {'braided_blonde'}
    assert set(card['replaced_tags']) == {'black_hair', 'ponytail'}
    output = search.DanbooruVueSearchNode().execute(json.dumps({**data, 'selected_tags': data['selected_tags'] + card['tags']}),
        character_tags='black_hair, ponytail, long_hair, blue_eyes')['result'][1]
    assert 'black hair' not in output and 'ponytail' not in output
    assert 'braided blonde' in output and 'long hair' in output and 'blue eyes' in output


def test_unselected_character_groups_and_no_candidates_preserve_original_traits(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('blonde_hair', 'hair.color')])
    data = {**controls(), 'gacha_character_mode': 'vary',
            'gacha_character_groups': dict(identity=False, body=False, hair=False, face=True)}
    card = search._database_gacha('black_hair, blue_eyes', 0, constraints=data)
    assert card['tags'] == [] and card['replaced_tags'] == [] and card.get('warning')


def test_provider_metadata_does_not_leak_credentials(search, monkeypatch):
    monkeypatch.setattr(search, '_rule_gacha', lambda *_, **__: {'tags': [
        {**row('sitting', 'pose.posture'), 'api_key': 'SECRET'}], 'api_key': 'SECRET'})
    card = search._draw_gacha_v2('rules', '', 0, controls())
    assert 'SECRET' not in json.dumps(card)


def test_character_history_tries_alternative_before_reporting_exhaustion(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('blonde_hair', 'hair.color'), row('red_hair', 'hair.color')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'gacha_avoid_duplicates': True,
            'gacha_history_id': 'two-character-options'}
    first = search._database_gacha('black_hair', 0, constraints=data)
    next_card = search._database_gacha('black_hair', 0, constraints=data)
    assert names(first) != names(next_card)
    assert not next_card.get('warning')
    exhausted = search._database_gacha('black_hair', 0, constraints=data)
    assert exhausted.get('warning')


def test_different_workflow_history_id_isolates_reused_node_number(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('blonde_hair', 'hair.color')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'gacha_avoid_duplicates': True,
            'gacha_history_id': 'old-workflow'}
    first = search._database_gacha('black_hair', 0, constraints=data)
    isolated = search._database_gacha('black_hair', 0, constraints={**data, 'gacha_history_id': 'new-workflow'})
    assert first['tags'] == isolated['tags'] and not isolated.get('warning')


def test_v2_catalog_is_cached_bounded_and_invalidated_by_annotation_refresh(search, monkeypatch):
    calls = []
    def catalog(settings):
        calls.append(settings)
        return [row('standing', 'pose.posture')]
    monkeypatch.setattr(search, '_load_gacha_catalog', catalog)
    search._database_gacha('', 0, constraints=controls())
    search._database_gacha('', 0, constraints=controls())
    assert len(calls) == 1
    search._background_annotations_saved()
    search._database_gacha('', 0, constraints=controls())
    assert len(calls) == 2


def test_pinned_saved_manual_trait_survives_execute_generated_conflict(search):
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {'tag': 'black_hair', 'source': 'manual', 'pinned': True},
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_database'},
        {'tag': 'custom_keep', 'source': 'manual'}]}
    output = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='black_hair')['result'][1]
    assert 'black hair' in output and 'custom keep' in output and 'blonde hair' not in output


def test_character_identity_from_annotations_can_be_randomized_and_replaced(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [
        row('old_character_(series)', 'identity.character'), row('new_character_(series)', 'identity.character')])
    data = {**controls(), 'gacha_character_mode': 'vary',
            'gacha_character_groups': dict(identity=True, body=False, hair=False, face=False)}
    card = search._database_gacha('old_character_(series), black_hair', 0, constraints=data)
    assert names(card) == {'new_character_(series)'}
    assert card['replaced_tags'] == ['old_character_(series)']
    output = search.DanbooruVueSearchNode().execute(json.dumps({**data, 'selected_tags': card['tags']}),
        character_tags='old_character_(series), black_hair')['result'][1]
    assert 'old character' not in output and 'new character' in output and 'black hair' in output


@pytest.mark.parametrize('mode,hair_enabled', [('vary', True), ('fixed', True), ('vary', False)])
def test_auto_preserves_current_hair_when_no_new_hair_is_drawn(search, monkeypatch, mode, hair_enabled):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('sitting', 'pose.posture')])
    data = {**controls(), 'auto_gacha': True, 'gacha_character_mode': mode,
        'gacha_character_groups': dict(identity=False, body=False, hair=hair_enabled, face=True),
        'selected_tags': [{**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'},
                          {**row('school_uniform', 'clothing.set'), 'source': 'gacha_v2'}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='black_hair, blue_eyes')['result'][1]
    assert 'blonde hair' in result and 'black hair' not in result
    assert 'sitting' in result and 'school uniform' not in result and 'blue eyes' in result


def test_auto_replaces_only_the_new_slot_preserving_other_saved_traits(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('red_hair', 'hair.color')])
    data = {**controls(), 'auto_gacha': True, 'gacha_character_mode': 'vary', 'selected_tags': [
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'},
        {**row('green_eyes', 'face.eyes'), 'source': 'gacha_v2'}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data), character_tags='black_hair, blue_eyes')['result'][1]
    assert 'red hair' in result and 'green eyes' in result
    assert all(value not in result for value in ['blonde hair', 'black hair', 'blue eyes'])


def test_manual_no_trait_candidate_reports_preserved_current_role_replacements(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('sitting', 'pose.posture')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'}]}
    card = search._database_gacha('black_hair, blue_eyes', 0, constraints=data)
    assert names(card) == {'sitting'}
    assert 'black_hair' in card['replaced_tags']
    merged = data['selected_tags'] + card['tags']
    result = search.DanbooruVueSearchNode().execute(json.dumps({**data, 'selected_tags': merged}),
        character_tags='black_hair, blue_eyes')['result'][1]
    assert 'blonde hair' in result and 'black hair' not in result and 'blue eyes' in result


def test_history_records_effective_saved_role_without_old_external_conflict(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('sitting', 'pose.posture')])
    data = {**controls(), 'gacha_avoid_duplicates': True, 'gacha_character_mode': 'fixed', 'selected_tags': [
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'}]}
    search._database_gacha('black_hair, blue_eyes', 0, constraints=data)
    full, character = search._gacha_policy._history[('workflow-a', '71')][-1]
    assert set(character) == {'blonde_hair', 'blue_eyes'}
    assert 'blonde_hair' in full and 'black_hair' not in full


def test_rare_reviewed_existing_trait_is_looked_up_without_expanding_candidate_pool(search):
    from test_danbooru_library import mod, tag, draft
    library = mod.Library(search.LIBRARY_PATH)
    evidence = tag('ultra_rare_tresses', post_count=1)
    library.save_page('tags', [evidence], {})
    library.save_drafts([draft('ultra_rare_tresses', facets=['hair.color'])], [evidence], 'fixture', auto_approve=True)
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'}],
        'selections': [{'tags': ['ultra_rare_tresses']}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data),
        character_tags='ultra_rare_tresses, blue_eyes')['result'][1]
    assert 'ultra rare tresses' not in result
    assert 'blonde hair' in result and 'blue eyes' in result
    assert all(item['tag'] != 'ultra_rare_tresses' for item in search._gacha_v2_catalog)


def test_weighted_external_group_replaces_leaf_and_preserves_unchanged_leaf_weight(search):
    data = {**controls(), 'gacha_character_mode': 'vary', 'selected_tags': [
        {**row('blonde_hair', 'hair.color'), 'source': 'gacha_v2'}]}
    result = search.DanbooruVueSearchNode().execute(json.dumps(data),
        character_tags='(black_hair, long_hair:1.2), blue_eyes')['result'][1]
    assert 'black hair' not in result
    assert '(long hair:1.2)' in result and 'blonde hair' in result and 'blue eyes' in result


@pytest.mark.parametrize('include_images', [True, False])
def test_history_counts_only_image_traits_that_reach_final_output(search, monkeypatch, include_images):
    monkeypatch.setattr(search, 'load_settings', lambda: {**search.DEFAULT_SETTINGS, 'include_selected_image_tags': include_images})
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [row('blonde_hair', 'hair.color')])
    data = {**controls(), 'gacha_character_mode': 'vary', 'gacha_avoid_duplicates': True,
            'gacha_history_id': 'image-traits-history'}
    search._draw_gacha_v2('database', 'black_hair', 0, data, [{'tag_groups': {'general': ['blue_eyes']}}])
    second = search._draw_gacha_v2('database', 'black_hair', 0, data, [{'tag_groups': {'general': ['green_eyes']}}])
    assert bool(second.get('warning')) is not include_images
    signatures = search._gacha_policy._history[('image-traits-history', '71')]
    if include_images:
        assert set(signatures[0][1]) == {'blonde_hair', 'blue_eyes'}
        assert set(signatures[1][1]) == {'blonde_hair', 'green_eyes'}
    else:
        assert set(signatures[1][1]) == {'blonde_hair'}


def test_rules_dedup_actually_resamples_local_source(search, monkeypatch):
    monkeypatch.setattr(search, '_load_gacha_catalog', lambda *_: [])
    data = {**controls(), 'gacha_avoid_duplicates': True, 'gacha_density': 'compact',
            'gacha_history_id': 'rules-resampling'}
    first = search._draw_gacha_v2('rules', '', 0, data)
    second = search._draw_gacha_v2('rules', '', 0, data)
    assert names(first) != names(second)
    assert not second.get('warning')


def test_provider_unknown_popularity_is_not_a_local_cold_tag_filter(search, monkeypatch):
    monkeypatch.setattr(search, '_rule_gacha', lambda *_, **__: {'provider': 'rules', 'tags': [
        {**row('sitting', 'pose.posture'), 'post_count': 0}]})
    data = {**controls(), 'gacha_min_post_count': 100000}
    assert names(search._draw_gacha_v2('rules', '', 0, data)) == {'sitting'}


def test_local_short_card_can_try_another_card_instead_of_claiming_exhaustion(search, monkeypatch):
    def source(context, seed, controls):
        posture = 'sitting' if int(seed) == 0 else 'standing'
        return {'provider': 'rules', 'tags': [row(posture, 'pose.posture'), row('smile', 'expression.emotion')]}
    monkeypatch.setattr(search, '_rule_gacha', source)
    data = {**controls(), 'gacha_avoid_duplicates': True, 'gacha_history_id': 'short-source-cards'}
    first = search._draw_gacha_v2('rules', '', 0, data)
    second = search._draw_gacha_v2('rules', '', 0, data)
    assert names(first) == {'sitting', 'smile'}
    assert names(second) == {'standing', 'smile'} and not second.get('warning')
