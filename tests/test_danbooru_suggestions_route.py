"""Exercise the registered HTTP handler without starting ComfyUI or a model."""
import ast
import asyncio
import json
from pathlib import Path
import threading
import time
from types import SimpleNamespace


SOURCE = Path(__file__).resolve().parents[1] / 'eagle_suite/danbooru_search.py'


def handler(search):
    tree = ast.parse(SOURCE.read_text(encoding='utf-8-sig'))
    definition = next(item for item in tree.body if isinstance(item, ast.AsyncFunctionDef)
                      and item.name == 'route_exclusion_suggestions')
    definition.decorator_list = []
    def response(data, status=200):
        return SimpleNamespace(data=data, status=status)
    namespace = {'asyncio': asyncio, 'web': SimpleNamespace(json_response=response),
                 'suggest_exclusion_tags': search, 'LIBRARY_PATH': 'fixed-local.sqlite3',
                 '_exclusion_suggestion_slots': asyncio.Semaphore(2)}
    exec(compile(ast.Module(body=[definition], type_ignores=[]), str(SOURCE), 'exec'), namespace)
    return namespace['route_exclusion_suggestions']


def test_route_reads_only_fixed_local_database_and_caps_results():
    calls = []
    def search(*args):
        calls.append(args)
        return {'items': [{'tag': 'black_hair', 'translation': '黑发', 'matched_by': 'translation'}],
                'partial': False, 'source': 'local_db'}
    result = asyncio.run(handler(search)(SimpleNamespace(query={'q': '黑发', 'limit': '999'})))
    assert result.status == 200 and result.data['success']
    assert calls == [('fixed-local.sqlite3', '黑发', 30)]
    assert result.data['items'][0]['tag'] == 'black_hair'


def test_invalid_input_never_starts_a_search_and_errors_do_not_leak_details():
    def search(*args):
        raise RuntimeError('private model key and database path')
    route = handler(search)
    for query in ({'q': '字' * 101}, {'q': 'x', 'limit': 'bad'}, {'q': 'x', 'limit': '0'}):
        result = asyncio.run(route(SimpleNamespace(query=query)))
        assert result.status == 400 and result.data['error'] == 'invalid_query'
    result = asyncio.run(route(SimpleNamespace(query={'q': 'x'})))
    assert result.status == 503
    assert 'private' not in json.dumps(result.data)


def test_concurrent_autocomplete_queries_have_two_worker_slots():
    active = 0
    peak = 0
    lock = threading.Lock()
    def search(*args):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(.015)
        with lock:
            active -= 1
        return {'items': [], 'partial': False, 'source': 'local_db'}
    async def run():
        route = handler(search)
        return await asyncio.gather(*(route(SimpleNamespace(query={'q': str(i)})) for i in range(6)))
    results = asyncio.run(run())
    assert peak == 2 and active == 0
    assert all(result.status == 200 for result in results)
