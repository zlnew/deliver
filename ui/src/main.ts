const root = document.getElementById("app");

async function probeHealth(): Promise<string> {
  try {
    const response = await fetch("/api/v1/health", { headers: { accept: "application/json" } });
    return response.ok ? "online" : `unavailable (${response.status})`;
  } catch {
    return "offline";
  }
}

if (root !== null) {
  root.textContent = "Deliver";
  void probeHealth().then((state) => {
    const status = document.getElementById("status");
    if (status !== null) {
      status.textContent = state;
    }
  });
}
