"""Truthful progress UI in both native renderers, without any model/API job."""
import argparse
import re
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import install_fixture
from check_danbooru_annotation_browser import BASE_URL, create_danbooru_node
from check_danbooru_background_browser import install_job_fixture


def run_case(browser, frontend, artifacts, modern):
    context=browser.new_context(viewport={"width":1800,"height":1100})
    page=context.new_page();page.set_default_timeout(10000)
    errors=[];prompts=[]
    page.on("pageerror",lambda error:errors.append(str(error)))
    page.on("request",lambda request:prompts.append(request.url) if request.method=="POST" and "/prompt" in request.url else None)
    page.add_init_script("""(()=>{const start=window.setInterval,stop=window.clearInterval;window.displayClocks=new Set();
        window.setInterval=(callback,delay,...args)=>{const id=start(callback,delay,...args);if(delay===1000)window.displayClocks.add(id);return id;};
        window.clearInterval=id=>{window.displayClocks.delete(id);return stop(id);};})();""")
    install_fixture(page,BASE_URL,modern,False,"legacy",frontend)
    state=install_job_fixture(page);state["supports_background"]=True;state["offline"]=False
    state["job"]={"job_id":"existing-progress","node_id":"1","status":"running","running":True,"scope":"all","batch":20,
        "processed":60,"applied":60,"completed_batches":3,"remaining":1114989,"total":1115049,
        "updated_at":time.time()-78,"message":"正在标注当前批次；完成后自动继续。"}
    def status(route):
        state["status_reads"]+=1
        if state["offline"]:return route.fulfill(status=503,json={"success":False,"error":"fixture offline"})
        job=dict(state["job"])
        if job.get("phase"):
            job["server_time"]=time.time()
            job["batch_elapsed_seconds"]=max(0,time.time()-job["batch_started_at"]) if job.get("batch_started_at") else 0
        route.fulfill(json={"success":True,"background":job})
    page.route(re.compile(r"/danbooru_search/library\?background_only=1"),status)
    try:
        create_danbooru_node(page)
        page.evaluate("""()=>{window.progressQueueCalls=0;const app=window.comfyAPI.app.app;
            app.queuePrompt=async()=>{window.progressQueueCalls++;throw Error('Unexpected model queue');};}""")
        badge=page.locator(".dbs-annotation-status")
        expect(badge).to_contain_text("运行中 · 已保存 60")
        baseline_clocks=page.evaluate("window.displayClocks.size")
        badge.click();panel=page.locator(".dbs-tag-library")
        expect(panel).to_contain_text("整体进度 0.005381%")
        expect(panel.locator(".dbs-background-stage")).to_contain_text("当前第 4 批 · 等待模型返回")
        expect(panel.locator(".dbs-background-save")).to_have_text("最近保存时间尚未确认")
        activity=panel.locator('[aria-label="当前批次活动"]')
        expect(activity).to_be_visible();assert activity.get_attribute("value") is None
        assert page.evaluate("window.displayClocks.size")==baseline_clocks+1
        before=panel.locator(".dbs-background-stage").inner_text()
        page.evaluate("""()=>{const graph=window.annotationFixtureNode.graph,change=graph.change.bind(graph);window.progressGraphChanges=0;
            graph.change=(...args)=>{window.progressGraphChanges++;return change(...args);};}""")
        reads=state["status_reads"]
        page.wait_for_timeout(1250)
        assert panel.locator(".dbs-background-stage").inner_text()!=before,"elapsed time must advance without a model token response"
        assert state["status_reads"]-reads<=1,"the one-second display clock must not become one-second polling"
        assert page.evaluate("window.progressQueueCalls")==0 and page.evaluate("window.progressGraphChanges")==0
        state["job"].update(processed=80,applied=80,completed_batches=4,remaining=1114969,updated_at=time.time())
        expect(badge).to_contain_text("已保存 80",timeout=10000)
        expect(panel.locator(".dbs-background-save")).to_contain_text("最近观察到保存")
        state["job"].update(phase="generate",batch_started_at=time.time()-30,last_saved_at=time.time()-35,phase_started_at=time.time()-30)
        expect(panel.locator(".dbs-background-stage")).to_contain_text("本批耗时",timeout=10000)
        expect(panel.locator(".dbs-background-save")).to_contain_text("最近保存：")

        state["job"].update(status="retrying",running=True,phase="retrying",batch=50,effective_batch=25,
            retry_at=time.time()+20,batch_started_at=0,error_code="annotation_schema_invalid",
            error_details={"field":"facets","row_index":2})
        expect(panel.locator(".dbs-background-retry")).to_contain_text("后自动重试",timeout=10000)
        expect(panel.locator(".dbs-background-batch-size")).to_contain_text("25 条（目标 50 条）")
        expect(panel.locator(".dbs-background-error-field")).to_contain_text("第 3 条 · 分类")
        expect(panel.get_by_role("button",name="暂停后台补全",exact=True)).to_be_enabled()
        assert activity.count()==0,"backoff must not imply an active model request"
        expect(panel.locator(".dbs-background-unlimited")).to_contain_text("运行总量不限")
        expect(panel.get_by_role("spinbutton",name="单次请求上限")).not_to_be_visible()
        retry_before=panel.locator(".dbs-background-retry").inner_text()
        page.wait_for_timeout(1200)
        assert panel.locator(".dbs-background-retry").inner_text()!=retry_before

        state["job"].update(status="paused",running=False,phase="paused",batch_started_at=0,last_batch_seconds=180,
            phase_started_at=time.time(),updated_at=time.time(),error_code="ReadTimeout",error_stage="generate",errors=2,
            retry_at=0,error_details={},can_resume=True,needs_reattach=True,message="本批未完成；断点已保留。")
        expect(panel).to_contain_text("API 响应超时",timeout=10000)
        expect(panel.get_by_role("button",name="继续后台补全",exact=True)).to_be_enabled()
        assert activity.count()==0,"paused timeout cannot imply that a model is still running"
        expect(badge).to_contain_text("已暂停 · 已保存 80")
        if artifacts:
            artifacts.mkdir(parents=True,exist_ok=True)
            page.locator(".dbs-settings-modal").screenshot(path=str(artifacts/(("nodes2" if modern else "classic")+"-background-progress.png")))
        page.locator(".dbs-settings-head").get_by_role("button",name="×",exact=True).click()
        assert page.evaluate("window.displayClocks.size")==baseline_clocks,"closing settings must stop its display clock"
        expect(badge).to_contain_text("已暂停 · 已保存 80")
        assert page.evaluate("window.progressQueueCalls")==0 and not prompts and not errors,(prompts,errors)
        print(("Nodes 2.0" if modern else "Classic")+": exact global progress, ticking elapsed time, truthful save timestamps, timeout pause and closed-panel badge passed",flush=True)
    finally:
        context.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--frontend-dir",type=Path,required=True);parser.add_argument("--artifacts",type=Path)
    args=parser.parse_args()
    with sync_playwright() as playwright,playwright.chromium.launch(channel="chrome",headless=True) as browser:
        for modern in (False,True):run_case(browser,args.frontend_dir,args.artifacts,modern)
