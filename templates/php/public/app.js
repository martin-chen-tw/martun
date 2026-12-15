const button = document.querySelector("#test-js");
const status = document.querySelector("#js-status");

button?.addEventListener("click", () => {
  if (status) status.textContent = "JavaScript is running.";
});
