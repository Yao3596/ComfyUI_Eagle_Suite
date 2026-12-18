"""Native UI checks for an explicitly started, server-owned annotation job."""
import argparse
import re
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import install_fixture
from check_danbooru_annotation_browser import BASE_URL, create_danbooru_node, read_selection_state


def install_job_fixture(page):
    state = {"job": None, "supports_background":False, "status_reads": 0, "pause_calls": [], "reviews": [], "edits": [],"apply_calls":0,"annotation_reads":[],
        "annotations": {
            "black_hair":{"name":"black_hair","cn_name":"黑发","facets":[],"rating":"safe","confidence":.9,"note":"需要核对","model":"fixture-model","status":"pending"},
            "white_shirt":{"name":"white_shirt","cn_name":"白衬衫","facets":[],"rating":"safe","confidence":.9,"note":"已采用","model":"fixture-model","status":"approved"},
        }}

    def library(route):
        query = parse_qs(urlsplit(route.request.url).query)
        if query.get("background_only") == ["1"]:
            state["status_reads"] += 1
            return route.fulfill(json={"success":True,"background":state["job"]})
        if route.request.method == "POST":
            payload = route.request.post_data_json
            if payload["action"]=="apply_pending_annotations":
                state["apply_calls"]+=1
                count=sum(record["status"]=="pending" for record in state["annotations"].values())
                for record in state["annotations"].values():record["status"]="approved"
                return route.fulfill(json={"success":True,"result":{"applied":count,"invalid":0,"skipped":0}})
            if payload["action"] == "background_pause":
                state["pause_calls"].append(payload)
                state["job"] = {**state["job"], "status":"paused", "running":False,
                    "needs_reattach":True,"can_resume":True,"message":"已在当前批次完成后暂停"}
                return route.fulfill(json={"success":True,"job":state["job"]})
            if payload["action"] == "edit_annotation":
                state["edits"].append(payload)
                edited = {**state["annotations"].pop(payload["source_name"]), "name":payload["tag"],
                    "tag":payload["tag"],"cn_name":payload["cn_name"],"note":payload["note"],"status":"approved"}
                state["annotations"][payload["tag"]] = edited
                return route.fulfill(json={"success":True,"annotation":edited})
            state["reviews"].append(payload)
        records = list(state["annotations"].values())
        pending=sum(record["status"]=="pending" for record in records)
        if query.get("include_annotations")==["1"]:
            state["annotation_reads"].append(query)
            needle=query.get("annotation_query",[""])[0].lower()
            records=[record for record in records if needle and (needle.replace(" ","_") in record["name"] or needle in record["cn_name"] or needle in record["note"])]
        else:records=[]
        payload={"success": True, "bootstrap":{"ready":True},
            "status":{"total":120,"translated":30,"official":120,"groups":2,
                      "annotations":{"pending":pending,"approved":len(state["annotations"])-pending}},
            "job":{"running":False},"annotations":records,
            "pending":[record for record in records if record["status"] == "pending"]}
        if state["supports_background"]:
            payload["background"]=state["job"]
            payload["capabilities"]={"automatic_annotations":True,"annotation_search":True}
        route.fulfill(json=payload)

    page.route(re.compile(r"/danbooru_search/library(?:\?|$)"), library)
    return state


def bind_model_queue(page):
    return page.evaluate("""() => {
        const app=window.comfyAPI.app.app,node=window.annotationFixtureNode;
        const slot=node.inputs.findIndex(input=>input.name==='api_config');
        const source=window.LiteGraph.createNode('EagleScrollAuditProbe');source.pos=[-500,-500];
        source.addOutput('api_config',node.inputs[slot].type);app.graph.add(source);
        if(!source.connect(source.outputs.length-1,node,slot))throw Error('fixture model port link failed');
        window.backgroundQueueCalls=[];
        app.queuePrompt=async(number,batch,targets)=>{
            const payload=JSON.parse(node.widgets.find(widget=>widget.name==='selection_data').value);
            const request=payload.library_background_request;
            window.backgroundQueueCalls.push({number,batch,targets,request:structuredClone(request)});
            await window.annotationBackgroundQueued(request);
            return true;
        };
        return String(node.id);
    }""")


def run_case(browser, frontend, modern):
    context = browser.new_context(viewport={"width":1800,"height":1100})
    page = context.new_page()
    page.set_default_timeout(10000)
    errors, prompts = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.on("request", lambda request: prompts.append(request.url) if request.method == "POST" and urlsplit(request.url).path in ("/prompt","/api/prompt") else None)
    install_fixture(page, BASE_URL, modern, False, "legacy", frontend)
    state = install_job_fixture(page)
    try:
        create_danbooru_node(page)
        page.evaluate("""()=>{
            const node=window.annotationFixtureNode,widget=node.widgets.find(item=>item.name==='selection_data');
            const payload=JSON.parse(widget.value||'{}');payload.library_enrichment_enabled=true;payload.library_enrichment_batch=25;payload.library_background_auto_approve=false;
            widget.value=JSON.stringify(payload);
        }""")
        node_id = bind_model_queue(page)

        # Replacing the JS callback avoids a nested sync Playwright call inside
        # an exposed function, while deliberately completing before queuePrompt.
        page.evaluate("""()=>{
            window.annotationBackgroundQueued=async request=>{
                const job={job_id:request.job_id||request.id,request_id:request.id,auto_approve:request.auto_approve,node_id:String(window.annotationFixtureNode.id),status:'running',running:true,
                    scope:'all',batch:request.batch,processed:20,applied:20,skipped:0,completed_batches:1,remaining:100,total:120,message:'后台正在连续补全'};
                window.annotationFixtureNode.onExecuted({danbooru_library_background:[job]});
            };
        }""")
        label = page.locator(".dbs-annotation-status")
        label.click()
        panel = page.locator(".dbs-tag-library")
        start = panel.get_by_role("button", name="开始后台连续补全", exact=True)
        expect(start).to_be_visible()
        assert page.evaluate("window.backgroundQueueCalls.length") == 0, "A saved legacy toggle must never start a background job"
        panel.get_by_text("高级请求设置", exact=True).click()
        expect(panel.get_by_role("spinbutton", name="单次请求上限")).to_have_value("25")
        assert panel.get_by_role("checkbox").count()==0
        assert panel.locator('[data-annotation-name]').count()==0
        assert not state["annotation_reads"] and state["apply_calls"]==0
        assert not panel.locator("details").evaluate("el=>el.open")
        start.click()
        expect(panel).to_contain_text("后台接口尚未加载，请重启 ComfyUI 并强刷页面")
        assert page.evaluate("window.backgroundQueueCalls.length") == 0, "Old Python must never receive an unsupported action"
        state["supports_background"]=True
        page.locator(".dbs-settings-head").get_by_role("button",name="×",exact=True).click()
        label.click()
        expect(panel).to_contain_text("已有 1 条注释已自动生效")
        assert state["apply_calls"]==1 and not state["annotation_reads"]
        start.click()
        page.wait_for_function("window.backgroundQueueCalls.length===1")
        request = page.evaluate("window.backgroundQueueCalls[0].request")
        assert request["action"] == "start" and request["scope"] == "all" and request["batch"] == 25
        assert request["auto_approve"] is True
        assert page.evaluate("window.backgroundQueueCalls[0].targets") == [node_id]
        state["job"] = {"job_id":request["id"],"node_id":node_id,"status":"running","running":True,"scope":"all","batch":25,
            "processed":20,"applied":20,"skipped":0,"completed_batches":1,"remaining":100,"total":120,"message":"后台正在连续补全"}
        expect(panel.get_by_role("button", name="暂停后台补全", exact=True)).to_be_visible()
        assert panel.locator('[data-annotation-name]').count()==0
        assert "library_background_request" not in read_selection_state(page), "one-shot startup request must be consumed"

        page.locator(".dbs-settings-head").get_by_role("button", name="×", exact=True).click()
        expect(panel).not_to_be_visible()
        reads = state["status_reads"]
        state["job"].update(processed=40,applied=40,completed_batches=2,remaining=80)
        page.wait_for_function("()=>window.annotationFixtureNode._dbsLibraryBackground?.processed===40", timeout=10000)
        assert state["status_reads"] > reads
        assert page.evaluate("window.backgroundQueueCalls.length") == 1, "Polling cannot requeue the node"
        page.evaluate("""job=>fetch('/danbooru_search/library',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'background_pause',job_id:job})})""", request["id"])
        label.click()
        resume = panel.get_by_role("button", name="继续后台补全", exact=True)
        expect(resume).to_be_visible()
        resume.click()
        page.wait_for_function("window.backgroundQueueCalls.length===2")
        resume_request = page.evaluate("window.backgroundQueueCalls[1].request")
        assert resume_request["action"] == "resume" and resume_request["job_id"] == request["id"]
        assert resume_request["auto_approve"] is True
        state["job"].update(status="completed",running=False,processed=120,applied=120,remaining=0,completed_batches=6,can_resume=False,needs_reattach=False,message="全部标签已处理完成，注释已生效")
        expect(panel).to_contain_text("全部标签已处理完成", timeout=10000)
        assert page.evaluate("window.backgroundQueueCalls.length") == 2
        assert not state["reviews"], "No per-record approval should be required"
        assert state["apply_calls"]==1 and not state["annotation_reads"]
        panel.get_by_role("textbox",name="查找英文标签或中文注释").fill("hair")
        panel.get_by_role("button",name="查询注释",exact=True).click()
        pending_card = panel.locator('[data-annotation-name="black_hair"]')
        pending_card.get_by_role("button",name="编辑",exact=True).click()
        pending_card.get_by_role("textbox", name="英文标签", exact=True).fill("brown_hair")
        pending_card.get_by_role("textbox", name="中文注释", exact=True).fill("棕色头发")
        pending_card.get_by_role("textbox", name="注释说明", exact=True).fill("人工核对修正")
        pending_card.get_by_role("button", name="保存修订", exact=True).click()
        expect(panel.locator('[data-annotation-name="brown_hair"]')).to_be_visible()
        assert state["edits"][-1] == {"action":"edit_annotation","pages":10,"batch":25,"source_name":"black_hair","tag":"brown_hair","cn_name":"棕色头发","note":"人工核对修正"}
        panel.get_by_role("textbox",name="查找英文标签或中文注释").fill("白衬衫")
        panel.get_by_role("button",name="查询注释",exact=True).click()
        approved_card = panel.locator('[data-annotation-name="white_shirt"]')
        expect(approved_card).to_contain_text("white shirt → 白衬衫")
        approved_card.get_by_role("button",name="编辑",exact=True).click()
        approved_card.get_by_role("textbox", name="中文注释", exact=True).fill("白色衬衫")
        approved_card.get_by_role("button", name="保存修订", exact=True).click()
        expect(panel).to_contain_text("修订已保存并立即生效")
        panel.get_by_role("textbox",name="查找英文标签或中文注释").fill("白色衬衫")
        panel.get_by_role("button",name="查询注释",exact=True).click()
        expect(approved_card).to_contain_text("white shirt → 白色衬衫")
        assert all(query["annotation_limit"]==["20"] for query in state["annotation_reads"])
        assert not prompts and not errors, (prompts, errors)
        print(("Nodes 2.0" if modern else "Classic") + ": compact automatic annotations, bounded search/edit, panel-independent background progress and pause/resume passed", flush=True)
    finally:
        context.close()


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir",type=Path,required=True)
    args=parser.parse_args()
    with sync_playwright() as playwright, playwright.chromium.launch(channel="chrome",headless=True) as browser:
        for modern in (False,True):run_case(browser,args.frontend_dir,modern)
