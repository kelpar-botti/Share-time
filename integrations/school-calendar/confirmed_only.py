"""Read only the user's existing reservation list. No booking or shuttle jobs are invoked."""
import re
from datetime import datetime, timezone
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.error import HTTPError
import fcntl, sys, time, json
from pathlib import Path
from urllib.parse import urlsplit
SOURCE = Path.home()/".local/libexec/driving-reservation-check"
sys.path.insert(0, str(SOURCE))

def get_list():
    from check_reservations import (ChromePipe, STATE, CHROME, school_origin, profile_in_use, read_list, attach)
    profile = (STATE / "profile").resolve(strict=True)
    start = (STATE/"school-bookmark-url").read_text().strip()
    if not school_origin(start) or urlsplit(start).path != "/ZADFavo/Favorite.aspx":
        raise ValueError('unexpected school')
    with (STATE / "reservation-check.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if profile_in_use(profile): raise RuntimeError("busy")
        browser = ChromePipe(CHROME,profile,time.monotonic()+120,headless=True)
        try:
            listing = read_list(browser, start, 30)
            if listing["state"]=="no_bookings": return listing, []
            pages=browser.call("Target.getTargets")["targetInfos"]
            details=[]
            for p in pages:
                if p.get("type")!="page" or not school_origin(p.get("url","")): continue
                session=attach(browser,p["targetId"])
                found=browser.call("Runtime.evaluate",{"expression": READ_ROWS, "returnByValue":True},session)["result"].get("value")
                if found: details.append(found)
            if len(details)!=1: raise ValueError("unverified list")
            return listing, details[0]
        finally:
            browser.close()

READ_ROWS = r"""(() => {
 const out=[];
 function look(doc) {
  if(!doc||!doc.body||doc.location.hostname!=="takasaki-motorschool.obic7.obicnet.ne.jp")return;
  if(doc.body.innerText.normalize("NFKC").includes("以下の予約をお持ちです")){
   const clean=doc.body.cloneNode(true);clean.querySelectorAll('script,style,noscript').forEach(e=>e.remove());
   const t=clean.textContent.normalize("NFKC").split('以下の予約をお持ちです')[1].split(/TOP\s*へ/i)[0];
   out.push(t.split(/\s+/).filter(x=>x&&x.length<27&&/^[0-9A-Za-z.()月火水木金土日/技能学科時限応場内路上トレーナー:~〜＞>・▼△▽]+$/.test(x)&&!/[0-9]{6}/.test(x)).slice(0,400))
  }
  for(const e of doc.querySelectorAll('frame,iframe')) if(e.contentDocument)look(e.contentDocument);
 }
 look(document);return out.length===1?out[0]:null
})()"""

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def extract(listing, items):
    if listing == {"state":"no_bookings", "reservations":[]} and not items:
        return []
    if listing.get("state") != "ok" or not listing.get("reservations"):
        raise ValueError("list")
    slots, i = [], 0
    for entry in listing["reservations"]:
        date = entry["date"]
        if items[i].replace('/', '-') != date:
            raise ValueError("date")
        i += 1
        if re.fullmatch(r'\([月火水木金土日]\)',items[i]):
            i += 1
        if items[i] != str(entry["count"]):
            raise ValueError("count")
        i += 1
        for _ in range(entry["count"]):
            m = re.fullmatch(r'(学科|技能)(\d{1,2})時限(\d{2}:\d{2})[~〜](\d{2}:\d{2})', items[i])
            if not m:
                raise ValueError("time")
            kind, period, start, end = m.groups()
            label = items[i+1]
            if kind == "学科" and re.fullmatch(r'応\d{1,2}', label):
                course = "theory_" + str(int(label[1:]))
            elif kind == "技能":
                course = {"MT路上":"mt_road","MT場内":"mt_yard","AT路上":"at_road","AT場内":"at_yard",
                          "MTトレーナー":"mt_trainer","トレーナー":"mt_trainer"}[label]
            else:
                raise ValueError("course")
            slots.append(dict(date=date,period=int(period),startTime=start,endTime=end,course=course))
            i += 2
            if i < len(items) and items[i] == ">":
                i += 1
    if any("時限" in v or re.match(r"^20\d\d/", v) for v in items[i:]):
        raise ValueError("additional rows")
    return slots

def send(payload, preview=False):
    token = (Path.home()/".config/driving-share-time/token").read_text().strip()
    url = "https://share-time-lyart.vercel.app/api/integrations/confirmed-lessons"
    data = json.dumps({**payload, "dryRun":preview}).encode()
    request = Request(url, data=data, headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"})
    with build_opener(NoRedirect()).open(request,timeout=40) as reply:
        result = json.load(reply)
    if not result.get("ok"):
        raise ValueError("response")
    print(json.dumps({k:result[k] for k in ("count","added","removed","pending") if k in result}))

def main():
    if sys.argv[1:] not in ([], ["--check"], ["--preview"]):
        return 2
    try:
        listing, items = get_list()
        slots = extract(listing, items)
        payload = {"source":"confirmed-list", "observedAt":datetime.now(timezone.utc).isoformat(),
                   "lessons":slots, "count":len(slots), "emptyConfirmed":listing["state"]=="no_bookings"}
        if "--check" in sys.argv:
            print(json.dumps(payload))
        else:
            send(payload, "--preview" in sys.argv)
        return 0
    except HTTPError as err:
        print("calendar response", err.code)
    except Exception as err:
        print("incomplete calendar read", type(err).__name__)
    return 1

if __name__ == "__main__":
    raise SystemExit(main())
