// Shiftbuck content pages. Nothing here is needed to read them: it only swaps the sign-up buttons for "Open app" when this browser is already signed in.
if (document.documentElement.classList.contains("in")) {
  document.querySelectorAll('a[href^="/app/?go="]').forEach(a => {
    if (a.getAttribute("href").endsWith("signin")) { a.textContent = "Sign out"; a.href = "/app/?signout=1"; }
    else { a.href = "/app/"; a.textContent = a.classList.contains("btn") && a.classList.contains("u6") ? "Open app" : "Open your app"; }
  });
}
