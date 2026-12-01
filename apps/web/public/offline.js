/* The offline page's only script: show the device-only personal reminder on request, and retry. */
(function () {
  var show = document.getElementById("show");
  var out = document.getElementById("reminder");
  var retry = document.getElementById("retry");

  function reveal(text) {
    out.textContent = text || "لا يوجد تذكير محفوظ على هذا الجهاز.";
    out.hidden = false;
    show.hidden = true;
  }

  show.addEventListener("click", function () {
    try {
      var open = indexedDB.open("masaha-device-tools", 1);
      open.onupgradeneeded = function () {
        // Never created from here: a database that does not exist yet has nothing to show.
        open.transaction.abort();
      };
      open.onerror = function () {
        reveal("");
      };
      open.onsuccess = function () {
        var db = open.result;
        if (!db.objectStoreNames.contains("personal-reminder")) {
          db.close();
          reveal("");
          return;
        }
        var get = db
          .transaction("personal-reminder", "readonly")
          .objectStore("personal-reminder")
          .get("reminder");
        get.onsuccess = function () {
          var value = get.result;
          db.close();
          reveal(value && typeof value.text === "string" ? value.text : "");
        };
        get.onerror = function () {
          db.close();
          reveal("");
        };
      };
    } catch (error) {
      reveal("");
    }
  });

  retry.addEventListener("click", function () {
    window.location.reload();
  });
})();
