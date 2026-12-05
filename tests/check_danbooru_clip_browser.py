"""Native CLIP-only Danbooru controls; all model and database writes are mocked."""
import argparse
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from check_gallery_browser_layout import install_fixture
from check_danbooru_annotation_browser import BASE_URL, create_danbooru_node, read_selection_state
from check_danbooru_background_browser import install_job_fixture


def run_case(browser, frontend, modern):
    context=browser.new_context(viewport={"width":1800,"height":1100})
    page=context.new_page();page.set_default_timeout(10000)
    errors=[];prompts=[];translations={"white_shirt":"白衬衫"}
    page.on("pageerror",lambda error:errors.append(str(error)))
    page.on("request",lambda request:prompts.append(request.url) if request.method=="POST" and urlsplit(request.url).path in ("/prompt","/api/prompt") else None)
    install_fixture(page,BASE_URL,modern,False,"legacy",frontend)
    state=install_job_fixture(page);state["supports_background"]=True
    def read_annotations(route):
        names=route.request.post_data_json["tags"]
        route.fulfill(json={"success":True,"translations":{name:translations.get(name,"") for name in names},
            "metadata":{name:{"cn_name":translations[name],"annotation_status":"approved","annotation_source":"model"} for name in names if name in translations}})
    page.route("**/danbooru_search/translate_tags_batch",read_annotations)
    def approve(_request):
        translations["black_hair"]="黑色头发"
        return {"status":"approved","applied":1,"applied_names":["black_hair"],"cached":1,"readback_names":["black_hair","white_shirt"]}
    page.expose_function("approveFixtureSelected",approve)
    try:
        create_danbooru_node(page)
        node_id=page.evaluate("""()=>{
            const app=window.comfyAPI.app.app,node=window.annotationFixtureNode;
            const slot=node.inputs.findIndex(input=>input.name==='clip');
            if(slot<0)throw Error('Missing optional clip input in staged node definition');
            const source=window.LiteGraph.createNode('EagleScrollAuditProbe');source.pos=[-500,-500];
            source.addOutput('clip','CLIP');app.graph.add(source);
            if(!source.connect(source.outputs.length-1,node,slot))throw Error('Fixture CLIP connection failed');
            window.clipQueueCalls=[];
            app.queuePrompt=async(number,batch,targets)=>{
                const payload=JSON.parse(node.widgets.find(widget=>widget.name==='selection_data').value);
                const request=payload.library_background_request||payload.selected_tag_enrichment_request;
                window.clipQueueCalls.push({number,batch,targets,request:structuredClone(request)});
                if(payload.library_background_request){
                    node.onExecuted({danbooru_library_background:[{status:'error',running:false,request_id:request.id,
                        message:'所连接 CLIP 不支持文本生成；请使用生成型 CLIP（Qwen3-VL等）'}]});
                }else{
                    const result=await window.approveFixtureSelected(request);
                    node.onExecuted({selected_annotation_result:[JSON.stringify(result)]});
                }
                return true;
            };
            return String(node.id);
        }""")
        page.locator(".dbs-annotation-status").click()
        panel=page.locator(".dbs-tag-library")
        expect(panel).to_contain_text("local_model > clip > api_config")
        expect(panel).to_contain_text("生成型 CLIP（Qwen3-VL等）")
        panel.get_by_role("button",name="开始后台连续补全",exact=True).click()
        expect(panel).to_contain_text("所连接 CLIP 不支持文本生成")
        assert page.evaluate("window.clipQueueCalls.length")==1
        background=page.evaluate("window.clipQueueCalls[0]")
        assert background["targets"]==[node_id]
        assert sorted(background["request"])==["action","auto_approve","batch","id","node_id","scope"]
        assert "library_background_request" not in read_selection_state(page)
        page.locator(".dbs-settings-head").get_by_role("button",name="×",exact=True).click()

        for name in ("black_hair","white_shirt"):
            page.locator(".dbte-add input").fill(name);page.locator(".dbte-add input").press("Enter")
        page.locator(".dbte-chip").filter(has_text="black hair").click()
        page.locator(".dbte-chip").filter(has_text="white shirt").click(modifiers=["Control"])
        annotate=page.get_by_role("button",name="一键添加中文注释",exact=True)
        annotate.click()
        expect(page.locator(".dbte-chip").filter(has_text="black hair")).to_contain_text("黑色头发")
        assert page.evaluate("window.clipQueueCalls.length")==2
        selected=page.evaluate("window.clipQueueCalls[1]")
        assert selected["targets"]==[node_id]
        assert selected["request"]["tags"]==["black_hair"]
        assert sorted(selected["request"])==["auto_apply_translations","batch","id","node_id","tags"]
        annotate.click()
        expect(page.locator(".dbte-selection-count").filter(has_text="已回读 2 条")).to_be_visible()
        assert page.evaluate("window.clipQueueCalls.length")==2,"Locally stored Chinese annotations must not queue CLIP again"
        assert not prompts and not errors,(prompts,errors)
        print(("Nodes 2.0" if modern else "Classic")+": CLIP-only native actions, unchanged payload, explicit capability error and local annotation reuse passed",flush=True)
    finally:
        context.close()


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument("--frontend-dir",type=Path,required=True);args=parser.parse_args()
    with sync_playwright() as playwright,playwright.chromium.launch(channel="chrome",headless=True) as browser:
        for modern in (False,True):run_case(browser,args.frontend_dir,modern)
