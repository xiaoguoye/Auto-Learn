const input = document.querySelector("#dashboard-url");
const saved = document.querySelector("#saved");

chrome.storage.local.get({ dashboardUrl: "http://127.0.0.1:9097" }).then((values) => {
  input.value = values.dashboardUrl;
});

document.querySelector("#save").addEventListener("click", async () => {
  let value;
  try {
    value = new URL(input.value).origin;
  } catch {
    saved.textContent = "请输入有效的面板地址。";
    return;
  }
  await chrome.storage.local.set({ dashboardUrl: value });
  saved.textContent = "已保存。";
});
