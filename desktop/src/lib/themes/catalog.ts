export function applyDesign(contrast: boolean): void {
  const data = document.documentElement.dataset;
  data.design = "midnight";
  if (contrast) data.contrast = "more";
  else delete data.contrast;
}
