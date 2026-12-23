const items = ["Pav", "Khari", "Nankhatai"]

function showMenu(list) {
  const menu = document.getElementById("menu")
  menu.replaceChildren(...list.map((name) => Object.assign(document.createElement("li"), { textContent: name })))
}

showMenu(items)
document.getElementById("open").addEventListener("click", () => document.getElementById("menu").toggleAttribute("hidden"))
