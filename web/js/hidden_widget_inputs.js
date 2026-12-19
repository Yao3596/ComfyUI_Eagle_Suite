/** Remove unused sockets whose controls are rendered by the node's own panel. */
export function installHiddenWidgetInputCleanup(nodeType, names) {
  const hiddenNames = new Set(names);
  function removeUnusedInputs(node) {
    // Classic LiteGraph can draw the sockets of hidden widget rows at the first port.
    // Use removeInput so LiteGraph also updates the indices of the remaining links.
    for (let index = (node.inputs?.length ?? 0) - 1; index >= 0; index--) {
      const input = node.inputs[index];
      if (hiddenNames.has(input?.name) && input.link == null) node.removeInput(index);
    }
  }

  const created = nodeType.prototype.onNodeCreated;
  nodeType.prototype.onNodeCreated = function () {
    const result = created?.apply(this, arguments);
    removeUnusedInputs(this);
    return result;
  };

  const configured = nodeType.prototype.onConfigure;
  nodeType.prototype.onConfigure = function () {
    const result = configured?.apply(this, arguments);
    // ComfyUI resolves the saved link indices after the configure hook returns.
    queueMicrotask(() => removeUnusedInputs(this));
    return result;
  };
}
