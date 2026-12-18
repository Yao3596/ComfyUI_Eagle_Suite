"""Version 2 draw policy. Pure local selection; no model, database or network I/O."""
from collections import OrderedDict, deque
import random
import re
import threading

from .danbooru_tag_format import tag_identity as _tag_identity


GROUP_DEFAULTS = dict(outfit=True, expression=True, pose=True, interaction=False,
                      world=True, camera=True, visual=True, adult=False)
CHARACTER_DEFAULTS = dict(identity=False, body=False, hair=True, face=True)
_history = OrderedDict()
_history_lock = threading.RLock()


def tag_identity(value):
    return _tag_identity(value).replace(' ', '_')


def normalize(settings):
    result = dict(settings)
    for key, defaults in [('gacha_groups', GROUP_DEFAULTS), ('gacha_character_groups', CHARACTER_DEFAULTS)]:
        raw = settings.get(key)
        raw = raw if isinstance(raw, dict) else {}
        result[key] = {name: raw[name] if type(raw.get(name)) is bool else default for name, default in defaults.items()}
    result['gacha_character_mode'] = 'vary' if settings.get('gacha_character_mode') == 'vary' else 'fixed'
    # A migrated workflow must never retain hidden quotas or off chips.
    result.update(gacha_allocation_mode='smart', gacha_category_counts={}, gacha_facet_counts={},
                  gacha_category_modes={}, gacha_facet_modes={}, gacha_facet_group_preferences=[])
    return result


def facet_group(facet):
    root = facet.split('.', 1)[0]
    if root in CHARACTER_DEFAULTS:
        return root
    if facet in {'action.self_contact', 'action.intimate'}:
        return 'adult'
    if root == 'clothing':
        return 'outfit'
    if root == 'expression' or facet == 'pose.gaze':
        return 'expression'
    if root == 'pose' or facet == 'action.movement':
        return 'pose'
    if root == 'action' or facet in {'scene.object', 'scene.food', 'scene.equipment', 'scene.instrument', 'scene.weapon'}:
        return 'interaction'
    if root in {'scene', 'environment'}:
        return 'world'
    if root == 'camera':
        return 'camera'
    if root in {'lighting', 'style'}:
        return 'visual'
    return None


_COLORS = r'(?:black|white|grey|gray|silver|brown|red|orange|yellow|blonde|blond|green|blue|purple|pink|aqua|cyan|multicolored|two-tone|rainbow)'
_SYNTAX = (
    ('hair.color', rf'{_COLORS}_hair'),
    ('hair.length', r'(?:very_long|long|medium|short|very_short|absurdly_long|shoulder-length)_hair'),
    ('hair.style', r'(?:ponytail|high_ponytail|low_ponytail|side_ponytail|twintails|braid|twin_braids|bob_cut|hime_cut|pixie_cut|hair_bun|double_bun|wavy_hair|curly_hair|straight_hair|bald)'),
    ('face.eyes', rf'{_COLORS}_eyes'),
    ('face.eyes', r'heterochromia'),
    ('face.pupils', r'(?:slit|horizontal|heart-shaped|star-shaped)_pupils'),
    ('face.ears', r'(?:pointy_ears|long_pointy_ears|elf_ears|animal_ears|cat_ears|dog_ears|rabbit_ears|fox_ears)'),
    ('body.skin', r'(?:dark|pale|tan|tanned|dark-skinned|light-skinned|blue|green|red)_skin'),
    ('body.build', r'(?:slim|muscular|plump|chubby|petite|curvy|fat)'),
    ('body.height', r'(?:tall|short)_female'),
    ('body.proportions', r'(?:small|medium|large|huge|gigantic|flat)_breasts'),
    ('identity.person', r'(?:\d+(?:girl|boy|other)s?|solo|multiple_girls|multiple_boys|male|female)'),
    ('identity.species', r'(?:human|elf|dark_elf|dwarf|orc|demon|angel|vampire|mermaid|fairy|android|robot|dragon|catgirl|foxgirl|wolfgirl)'),
    ('scene.object', r'(?:cup|teacup|umbrella|book|bag|phone|cellphone|flower|bouquet|ball|basket|bottle)'),
    ('scene.furniture', r'(?:desk|chair|table|bed|sofa|bookshelf|bench)'),
    ('scene.architecture', r'(?:window|door|stairs|bridge|building)'),
    ('environment.time', r'(?:day|night|morning|evening|dawn|dusk|winter|summer|spring|autumn|sunset|sunrise)'),
    ('environment.weather', r'(?:rain|snow|wind|fog|mist|storm)'),
    ('environment.sky', r'(?:sky|blue_sky|starry_sky|cloud|clouds)'),
    ('environment.water', r'(?:ocean|river|lake|waterfall)'),
    ('style.genre', r'(?:fantasy|cyberpunk|steampunk|pixel_art|watercolor|oil_painting|sketch)'),
)


def facets(item, infer=lambda _: ()):
    value = tag_identity(item.get('tag') or item.get('name') or '')
    found = set(infer(item)) | set(item.get('facets') or [])
    saved_slots = item.get('trait_slots') or []
    if isinstance(saved_slots, list):
        found.update(slot for slot in saved_slots if isinstance(slot, str) and facet_group(slot) in CHARACTER_DEFAULTS)
    if isinstance(item.get('trait_slot'), str) and facet_group(item['trait_slot']) in CHARACTER_DEFAULTS:
        found.add(item['trait_slot'])
    found.update(facet for facet, pattern in _SYNTAX if re.fullmatch(pattern, value))
    return found


def trait_slots(item, infer=lambda _: ()):
    return {facet for facet in facets(item, infer) if facet_group(facet) in CHARACTER_DEFAULTS}


def groups(item, infer=lambda _: (), kind=None):
    found = {facet_group(facet) for facet in facets(item, infer)} - {None}
    if found:
        return found
    return {dict(outfit='outfit', action='interaction', expression='expression', scene='world',
                 environment='world', composition='camera', lighting='visual', quality='visual').get(kind)} - {None}


def permitted(item, settings, infer=lambda _: (), kind=None):
    found = groups(item, infer, kind)
    if not found:
        return False
    for group in found:
        if group in CHARACTER_DEFAULTS:
            if settings.get('gacha_character_mode') != 'vary' or not settings['gacha_character_groups'].get(group):
                return False
        elif not settings['gacha_groups'].get(group):
            return False
    return True


def _parts(context):
    """Unweighted leaves for classification/lookup, preserving literal qualifiers."""
    leaves = []
    for part in split_prompt(context):
        group = _prompt_group(part)
        if group is None:
            leaves.append(part)
        else:
            leaves.extend(_parts(group[1]))
    return leaves


def split_prompt(value):
    parts, current, depth, quote, angle = [], [], 0, None, False
    text = str(value or '')
    emoticons = {index for match in re.finditer(r'(?<!\w)[:;=8xX][-^]?[()]+(?=$|[\s,;，；、])', text)
                 for index in range(match.start(), match.end())}
    for index, char in enumerate(text):
        escaped = index > 0 and text[index - 1] == '\\'
        if quote:
            current.append(char)
            if char == quote and not escaped:
                quote = None
        elif index in emoticons or escaped:
            current.append(char)
        elif char == '"' or (char == "'" and not ''.join(current).strip()):
            quote = char
            current.append(char)
        elif char == '<' and re.match(r'<[A-Za-z][^<>\r\n]*>', text[index:]):
            angle = True
            depth += 1
            current.append(char)
        elif char == '>' and angle:
            angle = False
            depth = max(0, depth - 1)
            current.append(char)
        elif char in '([{':
            depth += 1
            current.append(char)
        elif char in ')]}':
            depth = max(0, depth - 1)
            current.append(char)
        elif depth == 0 and char in ',;，；、\n\r':
            if ''.join(current).strip():
                parts.append(''.join(current).strip())
            current = []
        else:
            current.append(char)
    if ''.join(current).strip():
        parts.append(''.join(current).strip())
    return parts


def _prompt_group(value):
    if len(value) < 2 or value[0] not in '([' or value[-1] != {'(': ')', '[': ']'}[value[0]]:
        return None
    depth = 0
    for index, char in enumerate(value):
        if index and value[index - 1] == '\\':
            continue
        if char in '([':
            depth += 1
        elif char in ')]':
            depth -= 1
            if depth == 0 and index != len(value) - 1:
                return None
    if depth:
        return None
    inner, suffix = value[1:-1], ''
    weighted = re.fullmatch(r'(.*)(:\s*-?(?:\d+(?:\.\d*)?|\.\d+))', inner, re.S)
    if weighted:
        inner, suffix = weighted.groups()
    return value[0], inner, suffix, value[-1]


def filter_prompt(value, keep):
    output = []
    for part in split_prompt(value):
        group = _prompt_group(part)
        if group is None:
            if keep(part):
                output.append(part)
        else:
            inner = filter_prompt(group[1], keep)
            if inner:
                output.append(group[0] + inner + group[2] + group[3])
    return ', '.join(output)


def prompt_leaves(value):
    return _parts(value)


def _pinned(selected):
    return [item for item in (selected or []) if isinstance(item, dict) and item.get('pinned') and item.get('enabled', True)]


def finalize(card, settings, context='', selected=None, allowed=lambda *_: True, infer=lambda _: (), kind=lambda *_: None):
    settings = normalize(settings)
    pinned = _pinned(selected)
    pin_slots = set().union(*(trait_slots(item, infer) for item in pinned)) if pinned else set()
    output, seen, used_slots = [], set(), set()
    for raw in card.get('tags') or []:
        if not isinstance(raw, dict) or not raw.get('enabled', True):
            continue
        tag = tag_identity(raw.get('tag') or raw.get('name'))
        item = {**raw, 'tag': tag, 'facets': sorted(facets(raw, infer))}
        slots = trait_slots(item, infer)
        if not tag or tag in seen or slots & (pin_slots | used_slots):
            continue
        if not permitted(item, settings, infer, kind(tag)) or not allowed(item, settings):
            continue
        # Explicit metadata is sufficient for future execution without trusting
        # stale replaced_tags lists or the current database's classification.
        clean = {key: item[key] for key in ('tag', 'facets', 'rating', 'nsfw', 'post_count', 'weight', 'translation', 'kind') if key in item}
        clean.update(source=str(raw.get('source') or 'gacha_v2'), enabled=True, category='general')
        if not clean['source'].startswith('gacha'):
            clean['source'] = 'gacha_v2'
        if slots:
            clean['trait_slots'] = sorted(slots)
            clean['trait_slot'] = sorted(slots)[0]
        output.append(clean)
        used_slots.update(slots)
        seen.add(tag)
    old = [{'tag': value} for value in _parts(context)] + list(selected or [])
    replaced = []
    for item in old:
        item = {'tag': item} if isinstance(item, str) else item
        if not isinstance(item, dict) or item.get('pinned'):
            continue
        tag = tag_identity(item.get('tag'))
        if tag and tag not in seen and trait_slots(item, infer) & used_slots and tag not in replaced:
            replaced.append(tag)
    # Whitelist public metadata: provider responses may carry credentials or
    # private annotation/model payloads which do not belong in a workflow.
    result = {key: card[key] for key in ('name', 'provider', 'data_source', 'allocation', 'warning', 'post_id', 'validated') if key in card}
    return {**result, 'tags': output, 'replaced_tags': replaced, 'gacha_controls_version': 2}


def merge_draw(selected, card, infer=lambda _: ()):
    """Keep current character slots until this draw actually replaces them."""
    new = card.get('tags') or []
    changed = set().union(*(trait_slots(item, infer) for item in new)) if new else set()
    kept = []
    for item in selected or []:
        if isinstance(item, dict) and str(item.get('source') or '').startswith('gacha') and not item.get('pinned'):
            slots = trait_slots(item, infer)
            if not slots or slots & changed:
                continue
        kept.append(item)
    return kept + list(new)


def _effective(card, context, selected, settings, allowed, infer, kind):
    original = selected or []
    effective, transform = output_policy(merge_draw(selected, card, infer), settings, context, allowed, infer, kind)
    base = [{'tag': value} for value in _parts(context) if transform(value)] + [item for item in effective if isinstance(item, dict)]
    traits = {tag_identity(item.get('tag')) for item in base if trait_slots(item, infer) and item.get('enabled', True)}
    full = tuple(sorted({item['tag'] for item in card['tags']} | traits))
    prior = _parts(context) + [item.get('tag', '') if isinstance(item, dict) else item for item in original]
    replaced = list(card.get('replaced_tags') or [])
    for value in prior:
        for leaf in _parts(value):
            name = tag_identity(leaf)
            if not transform(leaf) and name not in replaced:
                replaced.append(name)
    card['replaced_tags'] = replaced
    return full, tuple(sorted(traits))


def draw(settings, seed, candidates, context='', selected=None, initial=None,
         allowed=lambda *_: True, infer=lambda _: (), kind=lambda *_: None, reference_context='', resample=None):
    """Bounded, per-node retries; history stores combinations rather than tags."""
    settings = normalize(settings)
    actual_context = ', '.join(filter(None, [context, reference_context]))
    try:
        seed = int(seed)
    except (ValueError, TypeError):
        seed = -1
    rng = random.Random(None if seed < 0 else seed)
    try:
        minimum = max(0, int(settings.get('gacha_min_post_count', 5000)))
    except (ValueError, TypeError):
        minimum = 5000
    baseline, baseline_filter = output_policy(selected, settings, context, allowed, infer, kind)
    fixed_names = {tag_identity(part) for part in _parts(context) if baseline_filter(part)}
    fixed_names.update(tag_identity(item.get('tag')) for item in baseline
                       if isinstance(item, dict) and item.get('enabled', True) and trait_slots(item, infer))
    def prepare(rows, provider=False):
        prepared = []
        for raw in rows:
            if not isinstance(raw, dict):
                continue
            tag = tag_identity(raw.get('tag') or raw.get('name'))
            if raw.get('category', 'general') != 'general' or int(raw.get('deprecated') or 0):
                continue
            if not provider and int(raw.get('post_count') or 0) < minimum:
                continue
            item = {**raw, 'tag': tag, 'facets': sorted(facets(raw, infer)),
                    'source': str(raw.get('source') or 'gacha_v2') if provider else 'gacha_database'}
            if tag and tag not in fixed_names and permitted(item, settings, infer, kind(tag)) and allowed(item, settings):
                prepared.append(item)
        return prepared

    local_candidates = prepare(candidates)
    key = (str(settings.get('gacha_history_id') or '')[:160], str(settings.get('node_id') or '')[:160])
    avoid = bool(settings.get('gacha_avoid_duplicates', True)) and all(key)
    lower, upper = {'compact': (4, 6), 'balanced': (7, 10), 'rich': (11, 15)}.get(settings.get('gacha_density'), (7, 10))
    with _history_lock:
        history = _history.get(key, ()) if avoid else ()
        for attempt in range(16 if avoid else 1):
            source_candidates = initial or []
            if attempt and resample is not None:
                try:
                    source_candidates = resample(attempt)
                except Exception:
                    source_candidates = initial or []
            prepared = {item['tag']: item for item in local_candidates}
            prepared.update({item['tag']: item for item in prepare(source_candidates, True)})
            # Character slots remain separate from purpose candidates. A source
            # card is a candidate pool, not an immutable mandatory tag list.
            traits, uses = {}, []
            for item in prepared.values():
                slots = trait_slots(item, infer)
                if slots:
                    traits.setdefault(tuple(sorted(slots)), []).append(item)
                else:
                    uses.append(item)
            values = []
            for slot, pool in sorted(traits.items()):
                values.append(rng.choices(pool, weights=[max(1, int(item.get('post_count') or 0)) ** .35 for item in pool])[0])
            pool = list(uses)
            for _ in range(min(len(pool), max(0, rng.randint(lower, upper) - len(values)))):
                chosen = rng.choices(pool, weights=[max(1, int(item.get('post_count') or 0)) ** .35 for item in pool])[0]
                pool.remove(chosen)
                values.append(chosen)
            card = finalize({'name': '本地标签库用途组合', 'provider': 'database', 'allocation': 'switches', 'tags': values},
                            settings, actual_context, selected, allowed, infer, kind)
            signature = _effective(card, actual_context, selected, settings, allowed, infer, kind)
            repeats_character = bool(settings['gacha_character_mode'] == 'vary' and any(settings['gacha_character_groups'].values())
                                     and signature[1] and any(prior[1] == signature[1] for prior in history))
            if not any(prior[0] == signature[0] for prior in history) and not repeats_character:
                break
        else:
            card['warning'] = '近期已抽过可用角色特征组合，有限重试未找到新组合。' if repeats_character else '近期已抽过可用搭配，有限重试未找到新组合。'
        if not card['tags']:
            card['warning'] = '当前开关与约束下没有可用候选；原有标签保持。'
        if avoid:
            _history.setdefault(key, deque(maxlen=32)).append(signature)
            _history.move_to_end(key)
            while len(_history) > 128:
                _history.popitem(last=False)
    return card


def output_policy(selected, settings, context='', allowed=lambda *_: True, infer=lambda _: (), kind=lambda *_: None):
    """Saved character traits are current values; controls govern new draws only."""
    settings = normalize(settings)
    manual = [item for item in (selected or []) if not isinstance(item, dict) or not str(item.get('source') or '').startswith('gacha') or item.get('pinned')]
    generated = [item for item in (selected or []) if isinstance(item, dict) and str(item.get('source') or '').startswith('gacha') and not item.get('pinned') and item.get('enabled', True)]
    pins = _pinned(manual)
    used_slots = set().union(*(trait_slots(item, infer) for item in pins)) if pins else set()
    current = []
    # Appended draw values win over previous values; explicit user pins win over both.
    for item in reversed(generated):
        slots = trait_slots(item, infer)
        if slots and not slots & used_slots:
            current.insert(0, item)
            used_slots.update(slots)
    nontraits = [item for item in generated if not trait_slots(item, infer)]
    card = finalize({'tags': nontraits}, settings, context, manual, allowed, infer, kind)
    current_names = {tag_identity(item['tag']) for item in current}
    pin_names = {tag_identity(leaf) for item in pins for leaf in _parts(item.get('tag'))}

    def keep(value):
        item = value if isinstance(value, dict) else {'tag': value}
        name = tag_identity(item.get('tag'))
        return name in pin_names or name in current_names or not (trait_slots(item, infer) & used_slots)

    def transform(value):
        return filter_prompt(value, keep)

    retained = []
    for item in manual:
        value = transform(item.get('tag') if isinstance(item, dict) else item)
        if value:
            retained.append({**item, 'tag': value} if isinstance(item, dict) else value)
    return retained + current + card['tags'], transform
