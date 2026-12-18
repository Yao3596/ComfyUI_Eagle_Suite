import { app } from "../../../scripts/app.js";

app.registerExtension({
    name: "EagleSuite.APIPromptStyles",

    beforeRegisterNodeDef(nodeType, nodeData) {
        if (nodeData.name !== "EagleAPIUnifiedNode") return;

        const previousConfigure = nodeType.prototype.onConfigure;
        nodeType.prototype.onConfigure = function(info) {
            const style = this.widgets?.find(widget => widget.name === "prompt_model_type");
            const named = info?.widgets_values_named;
            const values = info?.widgets_values;
            const index = style ? this.widgets.indexOf(style) : -1;

            // Migrate both workflow formats before the shared restore hook reuses them.
            if (named?.prompt_model_type === "SD3") named.prompt_model_type = "FLUX";
            if (Array.isArray(values) && index >= 0 && values[index] === "SD3") values[index] = "FLUX";

            const result = previousConfigure?.apply(this, arguments);
            if (style?.value === "SD3") style.value = "FLUX";
            return result;
        };
    },
});
