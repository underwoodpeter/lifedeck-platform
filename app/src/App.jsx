import PendingApprovals from "./components/PendingApprovals";
import LoginScreen from "./LoginScreen";
import { depositReturnTask } from "./tenants";
import { homeFrom, ridesCoveringTasks } from "./connections";
import { dueAutoPay } from "./autopay";
import { useState, useRef, useEffect, useMemo, lazy, Suspense } from "react";

// Tabs load when first opened, not with the app.
import { restoreSession, signOut, getIdToken } from "./auth";
import { ConflictsBanner } from "./components/conflicts";
import { getItems } from "./api";
import { loadData, restoreRecords, readCache, writeCache, clearCache, deleteEvent, deleteTraveler, patchEvent, patchTraveler, hydrateImageUrls, aiReview, getShares, addShare, removeShare, getWatches, createWatch, updateWatch, deleteWatch, runWatch, getPending, getSettings, updateSettings, regenerateIcalToken, getTravelRules, updateTravelRules, reevaluateTravelRules, getModelMigration, approveModelMigration, dismissModelMigration, getBackupInstanceStatus, startBackupInstance, stopBackupInstance, muteHeartbeatAlerts, unmuteHeartbeatAlerts, getResourceDashboard, getWanderbooksStats, getShowInfo, queueWrite, flushQueue, readQueue } from "./api";
import { NUM_FONT, FONTS, T, EVENT_LABELS, UTILITY_TYPE_LABELS, LOYALTY_TYPE_LABELS, COUNTRY_FLAGS, EMPTY_DATA } from "./lib/theme";
import { fmtHeartbeatAge, fmtBytes, uid } from "./lib/format";
import { isRcgCruise } from "./lib/cruise";
import { applyShowInfo, seasonOf, titleKey, withSummaryDate } from "./lib/shows";
import { DEFAULT_TRAVEL_RULES, autoSuggestActions, getMissing, getTravelerMissing, isEventLive } from "./lib/travel";
import { exportTripPDF, exportDocWalletPDF } from "./lib/pdf";
import { splitByTemplate } from "./lib/cashflow";
import { CopyBtn, ImagePopup } from "./components/shared";
import { ImageGalleryPopup } from "./components/cards";
import { Dashboard } from "./tabs/Dashboard";
import { BriefTab } from "./tabs/BriefTab";
import { AskPanel } from "./components/ask";
import { BedrockPanel } from "./components/bedrock";
import { PersonaMoney } from "./components/money";
import { HomeStrip } from "./components/home";
import { OfflineBoundary } from "./components/OfflineBoundary";
import { buildViews, inView, TAB_LABELS, OVERVIEW, PERSONAS } from "./lib/personas";
import { timelineInputs } from "./lib/timeline";
import { EditDrawer } from "./components/EditDrawer";
import { UtilityAccountDetail, AddUtilityAccountDrawer, AddBillDrawer } from "./components/utilities";
import { LoyaltyAccountDetail, AddLoyaltyAccountDrawer, AddBalanceDrawer } from "./components/loyalty";
import { TravelerPopup, SearchPanel, WatchEditor, AddEventPicker } from "./components/popups";
import { AiModelsCard } from "./components/models";
import { BedrockUsageCard, BackupsCard, RecoveryKeysCard, IdentityReviewCard, DemoVisitsCard, WanderbooksVisitsChart, WanderbooksRankedList, WanderbooksAdventureList } from "./components/systems";
const CruiseCalendarTab=lazy(()=>import("./tabs/CruiseCalendarTab").then(m=>({default:m.CruiseCalendarTab})));
const WatchListTab=lazy(()=>import("./tabs/WatchListTab").then(m=>({default:m.WatchListTab})));
const LabsTab=lazy(()=>import("./tabs/LabsTab").then(m=>({default:m.LabsTab})));
const MedicalHistoryTab=lazy(()=>import("./tabs/MedicalHistoryTab").then(m=>({default:m.MedicalHistoryTab})));
const UtilitiesTab=lazy(()=>import("./tabs/UtilitiesTab").then(m=>({default:m.UtilitiesTab})));
const LoyaltyTab=lazy(()=>import("./tabs/LoyaltyTab").then(m=>({default:m.LoyaltyTab})));
const WishlistTab=lazy(()=>import("./tabs/WishlistTab").then(m=>({default:m.WishlistTab})));
const WatchesTab=lazy(()=>import("./tabs/WatchesTab").then(m=>({default:m.WatchesTab})));
const MetricsTab=lazy(()=>import("./tabs/MetricsTab").then(m=>({default:m.MetricsTab})));
const HistoryTab=lazy(()=>import("./tabs/HistoryTab").then(m=>({default:m.HistoryTab})));
const NotesTab=lazy(()=>import("./tabs/NotesTab").then(m=>({default:m.NotesTab})));
const InventoryTab=lazy(()=>import("./tabs/InventoryTab").then(m=>({default:m.InventoryTab})));
const ItemsTab=lazy(()=>import("./tabs/ItemsTab").then(m=>({default:m.ItemsTab})));
// The same Personal Items, one identity, as a read-only view on Systems.
const ItemsView=lazy(()=>import("./tabs/ItemsTab").then(m=>({default:m.ItemsView})));
// A Home tile opens the Home tab at that area's card. The tab loads lazily
// and fetches its data first, so the card isn't there for a while: wait for
// it (up to 5s), land it just under the sticky header, and correct once if
// cards above it filled in meanwhile and pushed it down.
const scrollToHomeArea=area=>{
  const t0=Date.now();
  const place=smooth=>{
    const el=document.getElementById(`home-${area}`); if(!el) return null;
    const head=document.querySelector("[data-header]")?.offsetHeight||0;
    const top=el.getBoundingClientRect().top+window.scrollY-head-8;
    window.scrollTo({top:Math.max(0,top),behavior:smooth?"smooth":"auto"});
    return el;
  };
  const wait=()=>{
    if(place(true)) { setTimeout(()=>{const el=document.getElementById(`home-${area}`),head=document.querySelector("[data-header]")?.offsetHeight||0;
      if(el&&Math.abs(el.getBoundingClientRect().top-head-8)>24) place(false);},1200); return; }
    if(Date.now()-t0<5000) setTimeout(wait,100);
  };
  setTimeout(wait,50);
};
const HeatTab=lazy(()=>import("./tabs/HeatTab").then(m=>({default:m.HeatTab})));

// Tabs that can be switched off in Settings (settings.hiddenTabs). Timeline,
// Inbox, Settings and Systems always stay. Switching a tab off only hides it:
// what it feeds elsewhere (to-dos, Timeline cards) keeps working.
const OPTIONAL_TABS=[
  {id:"notes",icon:"📝",label:"Notes"},
  {id:"metrics",icon:"📊",label:"Metrics"},
  {id:"watches",icon:"👁",label:"Watches"},
  {id:"history",icon:"🕘",label:"History"},
  {id:"utilities",icon:"💵",label:"Cash Flow"},
  {id:"cruisecalendar",icon:"🚢",label:"Cruise Calendar"},
  {id:"watchlist",icon:"🎬",label:"Watch List"},
  {id:"loyalty",icon:"🎫",label:"Loyalty / Miles"},
  {id:"labs",icon:"🧪",label:"Labs"},
  {id:"medhistory",icon:"🏥",label:"Medical History"},
];

// ─── SHARED UI ────────────────────────────────────────────────────────────────
function ElapsedTimer(){
  const [secs,setSecs]=useState(0);
  useEffect(()=>{
    const t=setInterval(()=>setSecs(s=>s+1),1000);
    return()=>clearInterval(t);
  },[]);
  const warn=secs>20;
  return(
    <div style={{fontSize:11,color:warn?T.yellow:T.textLight,fontFamily:"'DM Mono',monospace",textAlign:"center"}}>
      {secs}s{warn?" · large dataset, hang tight…":""}
    </div>
  );
}

function PassportExpiryRow({expiry}){
  const d=Math.floor((new Date(expiry)-new Date())/86400000);
  const warn=d<180;
  return(
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
      <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Expires</span>
      <span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:warn?T.red:T.text,fontWeight:warn?700:400}}>
        {expiry}{warn?` ⚠ ${d}d left`:""}
      </span>
    </div>
  );
}

function TravelerSelector({travelers, selectedIds, onChange}){
  if(!travelers||travelers.length===0) return(
    <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",padding:"6px 0"}}>Add travelers first with the + next to the traveler names at the top</div>
  );
  return(
    <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:8,padding:"10px 12px"}}>
      <div style={{fontSize:11,color:T.textMid,fontFamily:"'Syne',sans-serif",fontWeight:700,marginBottom:8}}>Travelers</div>
      {travelers.map(t=>(
        <label key={t.id} style={{display:"flex",alignItems:"center",gap:8,marginBottom:6,cursor:"pointer"}}>
          <input type="checkbox" checked={(selectedIds||[]).includes(t.id)}
            onChange={e=>{const ids=selectedIds||[];onChange(e.target.checked?[...ids,t.id]:ids.filter(id=>id!==t.id));}}
            style={{width:15,height:15,accentColor:T.accent,cursor:"pointer"}}/>
          <span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:T.text}}>{t.name}</span>
        </label>
      ))}
    </div>
  );
}

// ─── WALLET IMAGE BUTTON ──────────────────────────────────────────────────────
function WalletImageBtn({images, onViewImage}){
  const [open,setOpen]=useState(false);
  return(
    <>
      <button onClick={()=>setOpen(true)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:7,padding:"3px 9px",fontSize:12,cursor:"pointer"}}>
        🖼{images.length>1&&<span style={{fontSize:10,fontFamily:"'DM Mono',monospace"}}>{images.length}</span>}
      </button>
      {open&&<ImageGalleryPopup images={images} onClose={()=>setOpen(false)}/>}
    </>
  );
}

// ─── SYNC PILL ────────────────────────────────────────────────────────────────
function SyncPill({status,pendingCount}){
  const cfg={syncing:{color:T.yellow,text:"syncing…"},saved:{color:T.green,text:"saved ✓"},offline:{color:T.orange,text:"offline"}}[status]||{};
  const text=pendingCount>0?`${cfg.text||"offline"} · ${pendingCount} pending`:cfg.text;
  if(!text)return null;
  return <span style={{fontSize:10,color:pendingCount>0?T.orange:cfg.color,fontFamily:"'DM Mono',monospace"}}>{text}</span>;
}

// ─── ROOT ─────────────────────────────────────────────────────────────────────
export default function App(){
  const [authState,setAuthState]=useState("loading");
  const [session,setSession]=useState(null);
  const [data,setData]=useState(null);
  const [tab,setTab]=useState("brief");
  const openHomeArea=area=>{setTab("heat");scrollToHomeArea(area);};
  // Overview / a person / a persona; its tabs show under the picker.
  const [viewId,setViewId]=useState("overview");
  const [editing,setEditing]=useState(null);
  const [focusField,setFocusField]=useState(null);
  const [syncStatus,setSyncStatus]=useState("idle");
  const [aiPanel,setAiPanel]=useState(false);
  const [aiResult,setAiResult]=useState(null);
  const [aiLoading,setAiLoading]=useState(false);

  const runAiReview=async()=>{
    setAiPanel(true);
    setAiLoading(true);
    setAiResult(null);
    try{
      const res=await aiReview();
      setAiResult(res);
    }catch(e){
      setAiResult({review:"Error running review — check console.",generatedAt:null});
    }
    setAiLoading(false);
  };
  const [visaPopup,setVisaPopup]=useState(null);
  const [showAddEvent,setShowAddEvent]=useState(false);
  const [imagePopup,setImagePopup]=useState(null);
  const [passportPopup,setPassportPopup]=useState(null);
  const [travelerPopup,setTravelerPopup]=useState(null);
  const [pdfExporting,setPdfExporting]=useState(false);
  const [showPdfMenu,setShowPdfMenu]=useState(false);
  const [showMoreMenu,setShowMoreMenu]=useState(false);
  const [showSearch,setShowSearch]=useState(false);
  const [jumpToDate,setJumpToDate]=useState(null);
  const [watches,setWatches]=useState([]);
  const [showWatchEditor,setShowWatchEditor]=useState(false);
  const [editingWatch,setEditingWatch]=useState(null);
  const [utilityDetailId,setUtilityDetailId]=useState(null);
  const [showAddUtilityAccount,setShowAddUtilityAccount]=useState(false);
  const [showAddUtilityBill,setShowAddUtilityBill]=useState(false);
  const [loyaltyDetailId,setLoyaltyDetailId]=useState(null);
  const [showAddLoyaltyAccount,setShowAddLoyaltyAccount]=useState(false);
  const [showAddLoyaltyBalance,setShowAddLoyaltyBalance]=useState(false);
  const [pendingQuickAdd,setPendingQuickAdd]=useState(null);
  const [shares,setShares]=useState([]);
  const [isGuest,setIsGuest]=useState(false);
  const [ownerName,setOwnerName]=useState(null);
  // Optional Systems cards (cdk/config.json "systems"): false hides the card.
  const [backupConfigured,setBackupConfigured]=useState(null);
  const [backupInstanceId,setBackupInstanceId]=useState(null);
  const [shareEmail,setShareEmail]=useState("");
  const [shareName,setShareName]=useState("");
  const [shareLoading,setShareLoading]=useState(false);
  const [shareError,setShareError]=useState("");
  const [pendingCount,setPendingCount]=useState(0);
  const [askOpen,setAskOpen]=useState(false);
  const [bedrockOpen,setBedrockOpen]=useState(false);
  const [settings,setSettings]=useState(null);
  const [noteToOpen,setNoteToOpen]=useState(null);
  const [icalToken,setIcalToken]=useState(null);
  const [travelRules,setTravelRules]=useState(DEFAULT_TRAVEL_RULES);
  const [travelRulesSaving,setTravelRulesSaving]=useState(false);
  const [reevaluateResult,setReevaluateResult]=useState(null);
  const [modelMigration,setModelMigration]=useState(null);
  const [modelMigrationBusy,setModelMigrationBusy]=useState(false);
  const [settingsSaving,setSettingsSaving]=useState(false);
  const [settingsError,setSettingsError]=useState("");
  const [backupInstanceState,setBackupInstanceState]=useState(null);
  const [heartbeatInfo,setHeartbeatInfo]=useState(null);
  const [backupStatusLoading,setBackupStatusLoading]=useState(false);
  const [backupActionLoading,setBackupActionLoading]=useState(false);
  const [backupActionError,setBackupActionError]=useState("");
  const [resourceDashboard,setResourceDashboard]=useState(null);
  const [resourceDashboardLoading,setResourceDashboardLoading]=useState(false);
  const [resourceDashboardError,setResourceDashboardError]=useState("");
  const [wanderbooksStats,setWanderbooksStats]=useState(null);
  const [wanderbooksStatsLoading,setWanderbooksStatsLoading]=useState(false);
  const [wanderbooksStatsError,setWanderbooksStatsError]=useState("");
  const [wanderbooksDays,setWanderbooksDays]=useState(30);
  const [pendingWrites,setPendingWrites]=useState(()=>readQueue().length);
  // Open Personal Items questions, for the tab's badge (refreshed when you leave the tab).
  const [itemQuestions,setItemQuestions]=useState(0);
  const prevTab=useRef(null);
  useEffect(()=>{
    const before=prevTab.current; prevTab.current=tab;
    if(authState!=="authed"||isGuest||tab==="items"||(before!==null&&before!=="items")) return;
    getItems().then(d=>setItemQuestions((d?.questions||[]).filter(q=>!q.answer||q.answer.status==="open").length)).catch(()=>{});
  },[authState,isGuest,tab]);
  const [importError,setImportError]=useState("");
  const importInputRef=useRef(null);

  const refreshPendingCount=()=>{
    getPending().then(r=>setPendingCount((r.items||[]).length)).catch(()=>{});
  };

  // Replays any offline edits queued in localStorage against the real API.
  // Must happen BEFORE the next loadData() — otherwise a successful load
  // overwrites the local cache with stale server data that doesn't yet
  // reflect edits made while offline, silently discarding them.
  const flushPendingWrites=async()=>{
    const {flushed,remaining}=await flushQueue();
    setPendingWrites(remaining);
    if(flushed>0){setSyncStatus("saved");setTimeout(()=>setSyncStatus("idle"),2000);}
    return remaining;
  };

  useEffect(()=>{
    restoreSession().then(sess=>{
      if(sess){setSession(sess);setAuthState("authed");}
      else setAuthState("unauthed");
    });
  },[]);

  // On reconnect: a session established while offline (see auth.js's
  // restoreSession) has no real idToken, so re-authenticate for real now
  // that a network call can actually reach Cognito, then flush the queue
  // and reload. Ship/hotel Wi-Fi never fires "online" (the phone stays
  // connected to Wi-Fi while the internet comes and goes), so while the
  // session is offline also retry when the app comes back to the
  // foreground and every 30s.
  const [reloadTick,setReloadTick]=useState(0);
  // The server's data has loaded this session: automatic saves (auto-pay,
  // ride tasks, show lookups) wait for it and never run on the cached copy,
  // which may be out of date (FUTURE_ARCHITECTURE §18.20).
  const [fresh,setFresh]=useState(false);
  useEffect(()=>{
    const handler=()=>{
      restoreSession().then(sess=>{
        if(sess&&!sess.offline){ setSession(sess); setReloadTick(t=>t+1); }
        else if(!sess){ setAuthState("unauthed"); setSession(null); }
      });
      flushPendingWrites();
    };
    window.addEventListener("online",handler);
    return ()=>window.removeEventListener("online",handler);
  },[]);
  useEffect(()=>{
    if(!session?.offline)return;
    const retry=()=>{
      if(document.visibilityState!=="visible")return;
      restoreSession().then(sess=>{
        if(sess&&!sess.offline){ setSession(sess); setReloadTick(t=>t+1); }
        else if(!sess){ setAuthState("unauthed"); setSession(null); }
      });
    };
    const iv=setInterval(retry,30000);
    document.addEventListener("visibilitychange",retry);
    return ()=>{ clearInterval(iv); document.removeEventListener("visibilitychange",retry); };
  },[session]);

  useEffect(()=>{
    if(authState!=="authed")return;
    // Cache-first: show whatever's cached immediately (it already reflects
    // any queued-but-unsynced edits, since save()/deleteItem() write through
    // to cache on every change) so returning users see their data instantly
    // instead of a blank "loading data…" screen, then quietly refresh from
    // the network in the background and swap in when it lands. The blocking
    // "loading data…" screen below only ever appears when there's no cache
    // at all, so its label can honestly say it's waiting on the network.
    const cachedFirst=readCache();
    if(cachedFirst) setData(cachedFirst);
    setSyncStatus("syncing");
    flushPendingWrites().finally(()=>{
    loadData()
      .then(async remote=>{
        const hydrated = await hydrateImageUrls(remote);
        setData(hydrated);
        writeCache(hydrated);
        setFresh(true);
        setSyncStatus("idle");
        // Capture guest status from response
        if(remote.isGuest) { setIsGuest(true); setOwnerName(remote.ownerName||"Shared"); setTab(t=>t==="brief"?"dashboard":t); }
        // Blocked — not owner, not shared
        if(remote.pendingAccess) { setData({...EMPTY_DATA, pendingAccess:true}); setSyncStatus("idle"); return; }
        // Load shares if owner
        // Load shares if owner
        if(!remote.isGuest) {
          getShares().then(r=>setShares(r.shares||[])).catch(()=>{});
          getWatches().then(r=>setWatches(r.watches||[])).catch(()=>{});
          refreshPendingCount();
          getSettings().then(r=>{setSettings(r.settings);setIcalToken(r.icalToken);if(r.settings?.openOn==="timeline") setTab(t=>t==="brief"?"dashboard":t);}).catch(()=>{});
          getTravelRules().then(r=>{if(r.rules) setTravelRules(r.rules);}).catch(()=>{});
          getModelMigration().then(r=>setModelMigration(r.migration||null)).catch(()=>{});
        }
      })
      .catch(()=>{
        const cached=readCache();
        setData(d=>d||cached||EMPTY_DATA);
        setSyncStatus(cached?"offline":"idle");
      });
    });
  },[authState,reloadTick]);


  const toggleAction=async (event, actionId)=>{
    const updatedEvent={...event, actions:(event.actions||[]).map(a=>
      a.id===actionId ? {...a, done:!a.done, doneDate:!a.done?new Date().toISOString():null} : a
    )};
    const newData={...data, events:data.events.map(e=>e.id===event.id?updatedEvent:e)};
    setData(newData);
    writeCache(newData);
    try{ await patchEvent(event.id, updatedEvent); }
    catch(e){ console.error("Toggle action failed:",e); queueWrite("patchEvent",event.id,updatedEvent); setPendingWrites(readQueue().length); }
  };
  const toggleItinerary=async (event)=>{
    const updatedEvent={...event, showItineraryDays:!event.showItineraryDays};
    const newData={...data, events:data.events.map(e=>e.id===event.id?updatedEvent:e)};
    setData(newData);
    writeCache(newData);
    try{ await patchEvent(event.id, updatedEvent); }
    catch(e){ console.error("Toggle itinerary days failed:",e); queueWrite("patchEvent",event.id,updatedEvent); setPendingWrites(readQueue().length); }
  };
  const handleSearchJump=(event)=>{
    setShowSearch(false);
    if(event.type==="note"){ setTab("notes"); setNoteToOpen({id:event.id,at:Date.now()}); return; }
    // A movie/show lives on the Watch list, and an undated event has no
    // day on the Timeline to jump to -- open it instead.
    if(event.type==="movie"){ setTab("watchlist"); openEdit(event); return; }
    if(!event.date){ openEdit(event); return; }
    const todayStr=new Date().toISOString().slice(0,10);
    const oneDayAgo=new Date(todayStr); oneDayAgo.setDate(oneDayAgo.getDate()-1);
    const oneDayAgoStr=oneDayAgo.toISOString().slice(0,10);
    const live=isEventLive(event,todayStr);
    const inPresent=!event.date||event.date>=oneDayAgoStr||live;
    setTab(inPresent?"dashboard":"history");
    setJumpToDate(event.date||"No date");
  };
  const openEdit=obj=>{setEditing(obj);setFocusField(null);};
  const openFlag=(obj,m)=>{setEditing(obj);setFocusField(m.field);};

  // A show added with just its name (email or + Add) gets its schedule
  // looked up once, in the background (a show still without a premiere
  // date is re-checked weekly until one's announced). showLookupAt marks
  // each attempt; only the schedule fields are merged
  // onto the latest copy, so an edit made meanwhile isn't lost.
  const showLookups=useRef(new Set());
  const dataRef=useRef(data); dataRef.current=data;
  useEffect(()=>{
    if(!data||isGuest||!fresh) return;
    const next=data.events.find(e=>e.type==="movie"&&!e.watched&&!e.venueAddress&&(!e.showLookupAt?!e.releaseCadence:!e.date&&Date.now()-Date.parse(e.showLookupAt)>7*864e5)&&(e.movieTitle||e.title)&&!showLookups.current.has(e.id));
    if(!next) return;
    showLookups.current.add(next.id);
    (async()=>{
      let fields={showLookupAt:new Date().toISOString()};
      try{
        const info=withSummaryDate((await getShowInfo({title:next.movieTitle||next.title,service:next.venueName,date:next.date})).info);
        // A bare show name means its next season. A schedule that has already
        // finished is the last season's (e.g. "Slow Horses" answered with
        // season 6 while season 7 is undated) -- keep just the summary, so the
        // show stays undated and is re-checked weekly.
        const today=new Date().toISOString().slice(0,10);
        const ended=info&&(info.finaleDate||(info.releaseCadence==="all"&&info.premiereDate)||"9999")<today;
        // Asked for one season, answered with another -- don't take its schedule.
        const asked=seasonOf(next.movieTitle||next.title), got=Number(info?.season)||null;
        if(info&&ended&&!/season|series|\bs\d/i.test(next.movieTitle||next.title||"")){
          if(info.summary&&!next.notes) fields.notes=info.summary;
        }else if(asked&&got&&asked!==got){
          // leave it undated; re-checked weekly
        }else if(info&&(info.premiereDate||info.episodes||info.releaseCadence)){
          const a=applyShowInfo(next,info);
          fields={...fields,...Object.fromEntries(["movieTitle","date","venueName","callTime","episodes","premiereEpisodes","releaseCadence","finaleDate","dropSchedule","notes"].map(k=>[k,a[k]]))};
        }
      }catch(err){ console.warn("show lookup failed",err); }
      const cur=dataRef.current?.events.find(e=>e.id===next.id);
      if(!cur) return;
      const merged={...cur,...fields};
      // Already on the list under another spelling -- fold this one into it.
      const dup=dataRef.current.events.find(o=>o.id!==cur.id&&o.type==="movie"&&!o.watched&&
        titleKey(o.movieTitle||o.title)===titleKey(merged.movieTitle||merged.title)&&(o.date||"")===(merged.date||""));
      if(dup){
        const fill=Object.fromEntries(["watchDate","notes","venueName","callTime","episodes","premiereEpisodes","releaseCadence","finaleDate"]
          .filter(k=>!dup[k]&&merged[k]).map(k=>[k,merged[k]]));
        const kept={...dup,...fill};
        setData(d=>{ const nd={...d,events:d.events.filter(e=>e.id!==cur.id).map(e=>e.id===dup.id?kept:e)}; writeCache(nd); return nd; });
        if(Object.keys(fill).length) patchEvent(kept.id,kept).catch(err=>console.warn("merge save failed",err));
        deleteEvent(cur.id).catch(err=>console.warn("duplicate delete failed",err));
        return;
      }
      setData(d=>{
        const nd={...d,events:d.events.map(e=>e.id===next.id?{...e,...fields}:e)};
        writeCache(nd); return nd;
      });
      patchEvent(merged.id,merged).catch(err=>console.warn("show lookup save failed",err));
    })();
  },[data,isGuest,fresh]);

  // A booked Uber/taxi that drops you where a trip leg starts ticks off the
  // "Book taxi/Uber" reminder for that leg.
  useEffect(()=>{
    if(!data||isGuest||!fresh) return;
    const covered=ridesCoveringTasks(data.events);
    if(!covered.length) return;
    const byEvent=new Map();
    covered.forEach(({event,actionId})=>byEvent.set(event.id,[...(byEvent.get(event.id)||[]),actionId]));
    const updated=[...byEvent].map(([id,ids])=>{
      const e=data.events.find(x=>x.id===id);
      return {...e,actions:e.actions.map(a=>ids.includes(a.id)?{...a,done:true}:a)};
    });
    setData(d=>{ const nd={...d,events:d.events.map(e=>updated.find(u=>u.id===e.id)||e)}; writeCache(nd); return nd; });
    updated.forEach(u=>patchEvent(u.id,u).catch(err=>console.warn("ride task save failed",err)));
  },[data,isGuest,fresh]);

  // Auto-pay rules (Netflix every month...) add their charge once it's due.
  useEffect(()=>{
    if(!data||isGuest||!fresh) return;
    const updated=dueAutoPay(data.events);
    if(!updated.length) return;
    setData(d=>{ const nd={...d,events:d.events.map(e=>updated.find(u=>u.id===e.id)||e)}; writeCache(nd); return nd; });
    updated.forEach(u=>patchEvent(u.id,u).catch(err=>{ console.warn("auto-pay save failed",err); queueWrite("patchEvent",u.id,u); }));
  },[data,isGuest,fresh]);

  const save=async updated=>{
    let newData;
    let saved;
    if(updated.type){
      const exists=data.events.find(e=>e.id===updated.id);
      const ev={...updated,_saved:true};
      // Auto suggestions are merged by id: a brand-new one is appended, but one
      // the user hasn't touched (still auto, not done) is refreshed in place --
      // needed because act_auto_checkin's daysBefore depends on a user-editable
      // date (checkInOpensDate) that can change after the reminder was first added.
      const merged=[...(ev.actions||[])];
      autoSuggestActions(ev,data.travelers,data.events,travelRules).forEach(s=>{
        const idx=merged.findIndex(a=>a.id===s.id);
        if(idx===-1) merged.push(s);
        else if(merged[idx].auto && !merged[idx].done) merged[idx]={...merged[idx],...s};
      });
      ev.actions=merged;
      newData=exists?{...data,events:data.events.map(e=>e.id===ev.id?ev:e)}:{...data,events:[...data.events,ev]};
      saved=ev;
      // A shareholder credit entered on a cruise is also a line in Cash Flow's
      // "Travel Credits" income account (one entry per booking, dated on the
      // sail date) -- added or kept in step here so it's never typed twice.
      const creditsAcct=isRcgCruise(ev)&&newData.events.find(e=>e.type==="utility_account"&&e.provider==="Travel Credits");
      if(creditsAcct&&ev.date){
        const entryId=`bh_obc${ev.bookingRef||ev.id}`;
        const amount=Number(ev.shareholderObc)||0;
        const [y,m]=ev.date.split("-").map(Number);
        const entry={id:entryId,statementDate:ev.date,periodStart:`${ev.date.slice(0,7)}-01`,periodEnd:`${ev.date.slice(0,7)}-${String(new Date(y,m,0).getDate()).padStart(2,"0")}`,
          totalAmount:amount,accountNumber:"Shareholder onboard credit",vendor:"Royal Caribbean Group",bookingRef:ev.bookingRef||null,notes:`${ev.ship||"Cruise"} · sails ${ev.date}`};
        const hist=creditsAcct.billHistory||[];
        const prev=hist.find(b=>b.id===entryId);
        const nextHist=amount?(prev?hist.map(b=>b.id===entryId?{...prev,...entry,notes:prev.notes||entry.notes}:b):[...hist,entry]):hist.filter(b=>b.id!==entryId);
        if(JSON.stringify(nextHist)!==JSON.stringify(hist)){
          const acct={...creditsAcct,billHistory:nextHist};
          newData={...newData,events:newData.events.map(e=>e.id===acct.id?acct:e)};
          patchEvent(acct.id,acct).catch(()=>{ queueWrite("patchEvent",acct.id,acct); setPendingWrites(readQueue().length); });
        }
      }
    } else {
      const exists=data.travelers.find(t=>t.id===updated.id);
      const tr={...updated,_saved:true};
      newData=exists?{...data,travelers:data.travelers.map(t=>t.id===tr.id?tr:t)}:{...data,travelers:[...data.travelers,tr]};
      saved=tr;
    }
    setData(newData);
    writeCache(newData);
    setEditing(null);
    // Only a record that actually changed is saved (§18.20).
    const before=updated.type?data.events.find(e=>e.id===updated.id):data.travelers.find(t=>t.id===updated.id);
    if(before&&JSON.stringify(before)===JSON.stringify(saved)) return;
    // PATCH just this one item, from the version it was read at.
    setSyncStatus("syncing");
    try{
      if(updated.type) await patchEvent(updated.id, saved);
      else             await patchTraveler(updated.id, saved);
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
      console.log("Saved to DynamoDB:", updated.id);
    } catch(e){
      console.error("Save failed:",e);
      setSyncStatus("offline");
      queueWrite(updated.type?"patchEvent":"patchTraveler", saved.id, saved);
      setPendingWrites(readQueue().length);
    }
  };

  // Bulk variant of save() for the lab-history importer -- N new events in
  // one local update instead of N re-renders, but still one PATCH per event
  // (same endpoint save() already uses) since there's no bulk-write route.
  const handleImportLabs=async newEvents=>{
    const withFlags=newEvents.map(ev=>({...ev,_saved:true}));
    const newData={...data,events:[...data.events,...withFlags]};
    setData(newData);
    writeCache(newData);
    setSyncStatus("syncing");
    try{
      await Promise.all(withFlags.map(ev=>patchEvent(ev.id,ev)));
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
    }catch(e){
      setSyncStatus("offline");
      withFlags.forEach(ev=>queueWrite("patchEvent",ev.id,ev));
      setPendingWrites(readQueue().length);
      throw e;
    }
  };

  // Several events saved at once, new or existing (a Notes paste import, a
  // rename rewriting [[links]] in other notes): one local update, one PATCH each.
  const saveEvents=async evs=>{
    const withFlags=evs.map(ev=>({...ev,_saved:true}));
    const byId=new Map(withFlags.map(ev=>[ev.id,ev]));
    const newData={...data,events:[...data.events.map(e=>byId.get(e.id)||e),...withFlags.filter(ev=>!data.events.some(e=>e.id===ev.id))]};
    setData(newData); writeCache(newData);
    setSyncStatus("syncing");
    const results=await Promise.allSettled(withFlags.map(ev=>patchEvent(ev.id,ev)));
    results.forEach((r,i)=>{ if(r.status==="rejected") queueWrite("patchEvent",withFlags[i].id,withFlags[i]); });
    setPendingWrites(readQueue().length);
    setSyncStatus(results.some(r=>r.status==="rejected")?"offline":"saved");
    setTimeout(()=>setSyncStatus("idle"),2000);
  };
  // A note's "About" chip opens that record where it normally opens.
  const openRecord=id=>{
    const t=data.travelers.find(x=>x.id===id);
    if(t) return setTravelerPopup(t);
    const e=data.events.find(x=>x.id===id);
    if(!e) return;
    if(e.type==="utility_account") setUtilityDetailId(e.id);
    else if(e.type==="loyalty_account") setLoyaltyDetailId(e.id);
    else openEdit(e);
  };

  // Several events at once (draft plan: remove selected / expired / whole
  // plan) -- same as deleteItem, one state update for all of them.
  const deleteEvents=async ids=>{
    const drop=new Set(ids);
    data.events.forEach(e=>{ if(drop.has(e.parentEventId)) drop.add(e.id); });
    const newData={...data,events:data.events.filter(e=>!drop.has(e.id))};
    setData(newData); writeCache(newData);
    setSyncStatus("syncing");
    const dropIds=[...drop];
    const results=await Promise.allSettled(dropIds.map(id=>deleteEvent(id)));
    results.forEach((r,i)=>{ if(r.status==="rejected") queueWrite("deleteEvent",dropIds[i],null); });
    setSyncStatus(results.some(r=>r.status==="rejected")?"offline":"saved");
    setTimeout(()=>setSyncStatus("idle"),2000);
  };

  // Draft plans' "Show on Timeline" switches live in settings.draftPlansShown.
  const toggleShowPlan=async plan=>{
    const cur=settings?.draftPlansShown||[];
    const next={...settings,draftPlansShown:cur.includes(plan)?cur.filter(p=>p!==plan):[...cur,plan]};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving plan visibility failed:",e); }
  };

  // Your edits to the Notes graph (hidden / confirmed / noted / added connections).
  const saveConnections=async connections=>{
    const next={...settings,connections};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving connections failed:",e); }
  };
  // Tips for a place, shown on transfer cards to or from it: Place notes'
  // text (title = the place), plus any still in the older settings.placeNotes.
  const placeTips=useMemo(()=>{
    const fromNotes=(data?.events||[]).filter(e=>e.type==="note"&&e.kind==="place"&&e.title&&e.body).map(n=>({id:n.id,place:n.title,notes:n.body}));
    const have=new Set(fromNotes.map(t=>t.place.trim().toLowerCase()));
    return [...fromNotes,...(settings?.placeNotes||[]).filter(t=>!have.has((t.place||"").trim().toLowerCase()))];
  },[data?.events,settings?.placeNotes]);

  // Overview, People (each traveler) and Personas -- see lib/personas.
  const views=useMemo(()=>buildViews(data?.travelers||[],settings||{}),[data?.travelers,settings]);
  // A tab opened from elsewhere (⋯ menu, a card's link) that the current
  // view doesn't have: show it under Overview when Overview has it.
  useEffect(()=>{
    const v=views.all.find(x=>x.id===viewId);
    if(!v) setViewId("overview");
    else if(!v.tabs.includes(tab)&&OVERVIEW.tabs.includes(tab)) setViewId("overview");
  },[tab,viewId,views]);
  const setOpenOn=async openOn=>{
    const next={...settings,openOn};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving Open on failed:",e); }
  };
  const togglePersonaHidden=async id=>{
    const cur=settings?.personas||[];
    const has=cur.find(p=>p.id===id);
    const personas=has?cur.map(p=>p.id===id?{...p,hidden:!p.hidden}:p):[...cur,{id,hidden:true}];
    const next={...settings,personas};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving personas failed:",e); }
  };

  const toggleMediaOnTimeline=async()=>{
    const next={...settings,mediaOnTimeline:settings?.mediaOnTimeline===false};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving Watch List visibility failed:",e); }
  };

  const toggleTabHidden=async id=>{
    const cur=settings?.hiddenTabs||[];
    const next={...settings,hiddenTabs:cur.includes(id)?cur.filter(t=>t!==id):[...cur,id]};
    setSettings(next);
    try{ const res=await updateSettings(next); setSettings(res.settings); }
    catch(e){ console.error("Saving tab visibility failed:",e); }
  };

  const addDraftCruise=plan=>{
    setEditing({id:"e_"+uid(),type:"cruise",date:"",draft:true,draftPlan:plan||"Unsorted drafts",_saved:false});
    setFocusField(null);
  };

  const deleteItem=async item=>{
    let newData;
    // Deleting an event also removes any AI-generated itinerary days that belong to it
    // (e.g. cruise port_call children) — they have no purpose without their parent.
    const childIds=item.type?data.events.filter(e=>e.parentEventId===item.id).map(e=>e.id):[];
    if(item.type) newData={...data,events:data.events.filter(e=>e.id!==item.id&&!childIds.includes(e.id))};
    else           newData={...data,travelers:data.travelers.filter(t=>t.id!==item.id)};
    // Update UI and cache immediately
    setData(newData);
    writeCache(newData);
    setEditing(null);
    // Call DELETE endpoint directly — most reliable, no debounce
    setSyncStatus("syncing");
    try{
      if(item.type){
        await deleteEvent(item.id);
        if(childIds.length) await Promise.all(childIds.map(id=>deleteEvent(id)));
      } else {
        await deleteTraveler(item.id);
      }
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
      console.log("Deleted from DynamoDB:", item.id);
    } catch(e){
      console.error("Delete failed:",e);
      setSyncStatus("offline");
      if(item.type){
        queueWrite("deleteEvent",item.id,null);
        childIds.forEach(id=>queueWrite("deleteEvent",id,null));
      } else {
        queueWrite("deleteTraveler",item.id,null);
      }
      setPendingWrites(readQueue().length);
    }
  };

  // Replaces all AI-generated child events (itinerary days) belonging to a parent
  // event — used by AI Fill so re-running it regenerates rather than duplicates.
  const replaceChildEvents=async(parentId,newChildren)=>{
    const oldChildren=data.events.filter(e=>e.parentEventId===parentId);
    const newData={...data,events:[...data.events.filter(e=>e.parentEventId!==parentId),...newChildren]};
    setData(newData);
    writeCache(newData);
    setSyncStatus("syncing");
    try{
      await Promise.all([
        ...oldChildren.map(e=>deleteEvent(e.id)),
        ...newChildren.map(e=>patchEvent(e.id,e)),
      ]);
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
    } catch(e){
      console.error("Failed to save itinerary days:",e);
      setSyncStatus("offline");
      oldChildren.forEach(c=>queueWrite("deleteEvent",c.id,null));
      newChildren.forEach(c=>queueWrite("patchEvent",c.id,c));
      setPendingWrites(readQueue().length);
    }
  };

  const handleExportTrip=async()=>{
    setShowPdfMenu(false); setPdfExporting(true);
    try{
      const todayStr=new Date().toISOString().slice(0,10);
      const events=data.events.filter(e=>e.date&&e.date>=todayStr);
      if(!events.length){alert("No upcoming events to export.");setPdfExporting(false);return;}
      const dates=events.map(e=>e.date).sort();
      await exportTripPDF(data.events,data.travelers,dates[0],dates[dates.length-1]);
    }catch(e){console.error(e);alert("Export failed.");}
    setPdfExporting(false);
  };

  const handleExportDocs=async()=>{
    setShowPdfMenu(false); setPdfExporting(true);
    try{
      await exportDocWalletPDF(data.travelers,data.events);
    }catch(e){console.error(e);alert("Export failed.");}
    setPdfExporting(false);
  };

  const handleSaveWatch=async(draft)=>{
    if(editingWatch){
      await updateWatch(draft.id,draft);
      setWatches(ws=>ws.map(w=>w.id===draft.id?draft:w));
    } else {
      const res=await createWatch(draft);
      setWatches(ws=>[...ws,res.watch]);
    }
    setShowWatchEditor(false);
    setEditingWatch(null);
  };

  const handleDeleteWatch=async(id)=>{
    if(!confirm("Delete this watch?"))return;
    await deleteWatch(id);
    setWatches(ws=>ws.filter(w=>w.id!==id));
  };

  const handleToggleWatch=async(w)=>{
    const updated={...w,active:!w.active,fired:w.fired&&w.active?w.fired:false};
    await updateWatch(w.id,updated);
    setWatches(ws=>ws.map(x=>x.id===w.id?updated:x));
  };

  const handleRunWatch=async(w)=>{
    try{
      const res=await runWatch(w.id);
      const updated={...w,lastChecked:new Date().toISOString(),lastResult:res.evaluation?.evidence||""};
      setWatches(ws=>ws.map(x=>x.id===w.id?updated:x));
      alert(`Result: ${res.evaluation?.triggered?"✓ Triggered":"Not triggered"}\nConfidence: ${Math.round((res.evaluation?.confidence||0)*100)}%\nEvidence: ${res.evaluation?.evidence||"none"}`);
    }catch(e){alert("Run failed — check console");}
  };

  const handleAddShare=async()=>{
    if(!shareEmail.trim()){setShareError("Enter an email address");return;}
    setShareLoading(true); setShareError("");
    try{
      const res=await addShare(shareEmail.trim(),shareName.trim());
      setShares(s=>[...s,res.share]);
      setShareEmail(""); setShareName("");
    }catch(e){
      setShareError(e.message||"Could not find that email. They need to sign up first.");
    }
    setShareLoading(false);
  };

  const handleRemoveShare=async(guestId)=>{
    try{
      await removeShare(guestId);
      setShares(s=>s.filter(x=>x.guestUserId!==guestId));
    }catch(e){alert("Failed to remove. Try again.");}
  };

  const handleSaveSettings=async()=>{
    setSettingsSaving(true); setSettingsError("");
    try{
      const res=await updateSettings(settings);
      setSettings(res.settings);
    }catch(e){
      setSettingsError(e.message||"Could not save settings. Try again.");
    }
    setSettingsSaving(false);
  };

  const handleSaveTravelRules=async()=>{
    setTravelRulesSaving(true);
    try{
      const res=await updateTravelRules(travelRules);
      setTravelRules(res.rules);
    }catch(e){
      setSettingsError(e.message||"Could not save travel rules. Try again.");
    }
    setTravelRulesSaving(false);
  };

  // The retroactive half of the fix: re-runs the ETIAS/UK-ETA/insurance
  // checks against every already-booked future trip using whatever rules
  // are CURRENTLY saved, so updating the lists above (e.g. a passport
  // country losing its ETIAS exemption) patches trips booked before that
  // change instead of only affecting new bookings going forward.
  const handleReevaluateTravelRules=async()=>{
    setTravelRulesSaving(true); setReevaluateResult(null);
    try{
      const res=await reevaluateTravelRules();
      setReevaluateResult(res);
      if(res.patched>0){
        loadData().then(async r=>{const h=await hydrateImageUrls(r);setData(h);writeCache(h);}).catch(()=>{});
      }
    }catch(e){
      setSettingsError(e.message||"Could not re-check existing trips. Try again.");
    }
    setTravelRulesSaving(false);
  };

  const handleApproveModelMigration=async()=>{
    setModelMigrationBusy(true);
    try{
      const res=await approveModelMigration();
      setModelMigration(res.migration);
    }catch(e){
      setSettingsError(e.message||"Could not record approval. Try again.");
    }
    setModelMigrationBusy(false);
  };
  const handleDismissModelMigration=async()=>{
    setModelMigrationBusy(true);
    try{
      const res=await dismissModelMigration();
      setModelMigration(res.migration);
    }catch(e){
      setSettingsError(e.message||"Could not record dismissal. Try again.");
    }
    setModelMigrationBusy(false);
  };

  const handleGenerateOrRegenerateLink=async(isRegen)=>{
    if(isRegen && !window.confirm("Regenerating breaks any calendar app already subscribed to your old link — you'll need to re-subscribe with the new one. Continue?")) return;
    setSettingsSaving(true); setSettingsError("");
    try{
      const res=await regenerateIcalToken();
      setIcalToken(res.icalToken);
    }catch(e){
      setSettingsError(e.message||"Could not generate calendar link. Try again.");
    }
    setSettingsSaving(false);
  };

  const icalFeedUrl=icalToken?`${import.meta.env.VITE_API_URL?.replace(/\/$/,"")}/calendar/${icalToken}`:null;

  // Fetch-on-first-open, not on every Settings mount -- this hits a real
  // EC2 DescribeInstances call, no point doing that unless the AWS tab is
  // actually the one being looked at.
  useEffect(()=>{
    if(tab!=="aws" || backupInstanceState!==null || backupStatusLoading) return;
    setBackupStatusLoading(true);
    getBackupInstanceStatus()
      .then(res=>{setBackupConfigured(res.configured!==false);if(res.configured===false)return;setBackupInstanceId(res.instanceId||null);setBackupInstanceState(res.state);setHeartbeatInfo(res.heartbeat||null);})
      .catch(e=>setBackupActionError(e.message||"Could not load instance status."))
      .finally(()=>setBackupStatusLoading(false));
  },[tab]);

  // Same lazy-fetch-once pattern -- this one lists every Lambda/S3 bucket
  // in the account plus a CloudWatch metrics batch, no point doing that
  // unless the Resources section is actually being looked at.
  useEffect(()=>{
    if(tab!=="aws" || resourceDashboard!==null || resourceDashboardLoading) return;
    setResourceDashboardLoading(true);
    getResourceDashboard()
      .then(res=>setResourceDashboard(res))
      .catch(e=>setResourceDashboardError(e.message||"Could not load resource dashboard."))
      .finally(()=>setResourceDashboardLoading(false));
  },[tab]);

  // Same lazy-fetch pattern, but also re-fetches when wanderbooksDays
  // changes (unlike the two above, which are effectively fetch-once per
  // Settings-panel open) -- switching the date-range filter is a real
  // parameter change to the underlying Athena queries, not just a
  // re-render of already-fetched data.
  useEffect(()=>{
    if(tab!=="aws" || wanderbooksStats!==null || wanderbooksStatsLoading) return;
    setWanderbooksStatsLoading(true);
    getWanderbooksStats(wanderbooksDays)
      .then(res=>setWanderbooksStats(res))
      .catch(e=>setWanderbooksStatsError(e.message||"Could not load Wanderbooks stats."))
      .finally(()=>setWanderbooksStatsLoading(false));
  },[tab,wanderbooksDays]);

  // Reset cached AWS-tab status on close so reopening it re-fetches fresh
  // state instead of showing whatever was last seen (the instance's real
  // state can change from outside this app, e.g. the Console mobile app).
  const closeAwsPanel=()=>{
    setBackupInstanceState(null);
    setHeartbeatInfo(null);
    setBackupActionError("");
    setResourceDashboard(null);
    setResourceDashboardError("");
    setWanderbooksStats(null);
    setWanderbooksStatsError("");
  };

  const handleWanderbooksDaysChange=(days)=>{
    setWanderbooksDays(days);
    setWanderbooksStats(null);
    setWanderbooksStatsError("");
  };

  const handleBackupInstanceAction=async(action)=>{
    setBackupActionLoading(true); setBackupActionError("");
    try{
      const res = action==="start" ? await startBackupInstance() : await stopBackupInstance();
      // Start/Stop return immediately once AWS accepts the request -- the
      // instance is still transitioning (pending/stopping), not yet at its
      // final state, so reflect that rather than re-querying too early.
      setBackupInstanceState(action==="start"?"pending":"stopping");
    }catch(e){
      setBackupActionError(e.message||`Could not ${action} the instance. Try again.`);
    }
    setBackupActionLoading(false);
  };

  const handleMuteAction=async(body)=>{
    setBackupActionLoading(true); setBackupActionError("");
    try{
      if(body) await muteHeartbeatAlerts(body);
      else await unmuteHeartbeatAlerts();
      const res=await getBackupInstanceStatus();
      setBackupInstanceState(res.state);
      setHeartbeatInfo(res.heartbeat||null);
    }catch(e){
      setBackupActionError(e.message||"Could not update mute settings. Try again.");
    }
    setBackupActionLoading(false);
  };

  // Local backup file — a safety net independent of the browser cache: if
  // the app or its localStorage ever ends up empty/corrupted, this lets you
  // get back to a known-good state without needing a connection at all.
  const handleExportBackup=()=>{
    const backup={
      events:data.events||[], travelers:data.travelers||[],
      visas:data.visas||[], currencies:data.currencies||[],
      exportedAt:new Date().toISOString(),
    };
    const blob=new Blob([JSON.stringify(backup,null,2)],{type:"application/json"});
    const url=URL.createObjectURL(blob);
    const a=document.createElement("a");
    a.href=url; a.download=`lifedeck-backup-${new Date().toISOString().slice(0,10)}.json`;
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportFile=async(e)=>{
    const file=e.target.files?.[0];
    e.target.value=""; // allow re-selecting the same file again later
    if(!file) return;
    setImportError("");
    try{
      const parsed=JSON.parse(await file.text());
      if(!Array.isArray(parsed.events)) throw new Error("Not a LifeDeck backup file");
      const travelers=parsed.travelers||[];
      if(!window.confirm(`Restore ${parsed.events.length} event(s) and ${travelers.length} traveler(s) from this backup?\n\nRecords deleted since come back; records already here stay as they are now; permanently erased ones never come back. Your decision is recorded. This needs a connection.`)) return;
      // Your journaled restore on the server (records.js): never queued, never
      // a plain save, so a deletion is only ever undone by this decision.
      const r=await restoreRecords([...parsed.events.map(data=>({kind:"EVENT",data})),...travelers.map(data=>({kind:"TRAVELER",data}))]);
      setReloadTick(t=>t+1);
      setImportError(`Restored ${r.restored}, added ${r.created}, kept ${r.kept} as they are${r.refused?.length?`; ${r.refused.length} not restored (erased, or holding masked values)`:""}.`);
    }catch(err){
      setImportError(err.message||"Could not read that file — is it a LifeDeck backup?");
    }
  };

  // Quick-add event pre-filled from an action card — opens type picker first
  const quickAddFromAction=(action,sourceEvent)=>{
    // Calculate the action's trigger date
    const anchor = (sourceEvent.type==="document"||sourceEvent.type==="policy")
      ? (sourceEvent.checkOutDate||sourceEvent.coverageEnd||sourceEvent.date)
      : sourceEvent.date;
    const anchorDate = new Date((anchor||new Date().toISOString().slice(0,10))+"T12:00:00");
    anchorDate.setDate(anchorDate.getDate()+(action.daysBefore||0));
    const actionDate = anchorDate.toISOString().slice(0,10);
    // Store context so addEvent can pick it up after type is chosen
    setPendingQuickAdd({ date: actionDate, title: action.text||"", sourceEvent });
    setShowAddEvent(true);
  };

  const addEvent=type=>{
    setShowAddEvent(false);
    const defaults={};
    if(type==="movie") defaults.refTz="EDT";
    if(type==="hike") defaults.actions=[
      {id:"a_"+uid(),text:"Check trail conditions & weather",daysBefore:-1,done:false},
      {id:"a_"+uid(),text:"Download offline map",daysBefore:0,done:false},
    ];
    // If triggered from an action card, pre-fill date and title
    if(pendingQuickAdd){
      defaults.date = pendingQuickAdd.date;
      defaults.venueName = pendingQuickAdd.title;
      defaults.notes = `From action on ${pendingQuickAdd.sourceEvent?.venueName||EVENT_LABELS[pendingQuickAdd.sourceEvent?.type]||""}`;
      setPendingQuickAdd(null);
    }
    // You're on your own bookings unless you say otherwise -- the "This is
    // me" traveler from Settings, with their first passport.
    const me=data.travelers.find(t=>t.id===settings?.selfTravelerId);
    if(me&&["flight","hotel","short_term_rental","car_rental","train","ferry","cruise","bus"].includes(type)){
      defaults.travelerPassports=[{travelerId:me.id,passportId:me.passports?.[0]?.id||null}];
    }
    setEditing({id:"e_"+uid(),type,date:"",_saved:false,...defaults});
    setFocusField(null);
  };

  const addTraveler=()=>{
    setEditing({id:"t_"+uid(),name:"",dob:"",photoKey:null,photoUrl:null,passports:[{id:"pp_"+uid(),country:"USA",number:"",expiry:"",imageKey:null,imageUrl:null}],_saved:false});
    setFocusField(null);
  };

  const handleCreateUtilityAccount=(utilityType,provider,direction)=>{
    const acct={id:"e_"+uid(),type:"utility_account",utilityType,provider,direction:direction||"expense",accountNumber:"",venueAddress:"",billHistory:[],_saved:false};
    save(acct);
    setShowAddUtilityAccount(false);
    setUtilityDetailId(acct.id);
    setShowAddUtilityBill(true);
  };

  const handleSaveUtilityBill=async bill=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    const existing=(acct.billHistory||[]).some(b=>b.id===bill.id);
    if(existing||!acct.splitTemplate?.deductions?.length){
      const billHistory=existing?acct.billHistory.map(b=>b.id===bill.id?bill:b):[...(acct.billHistory||[]),bill];
      save({...acct,billHistory});
      setShowAddUtilityBill(false);
      return;
    }
    // New payment on an account with a deductions template: gross onto this
    // account, each deduction onto its target -- one local update for all
    // of them (separate save() calls would race on the stale `data` closure).
    const {bill:grossBill,extra}=splitByTemplate(bill,acct.splitTemplate);
    const changed=new Map([[acct.id,{...acct,billHistory:[...(acct.billHistory||[]),grossBill],_saved:true}]]);
    extra.forEach(({accountId,bill:b})=>{
      const t=changed.get(accountId)||data.events.find(e=>e.id===accountId);
      if(t) changed.set(accountId,{...t,billHistory:[...(t.billHistory||[]),b],_saved:true});
    });
    const newData={...data,events:data.events.map(e=>changed.get(e.id)||e)};
    setData(newData);
    writeCache(newData);
    setShowAddUtilityBill(false);
    setSyncStatus("syncing");
    try{
      await Promise.all([...changed.values()].map(ev=>patchEvent(ev.id,ev)));
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
    }catch(e){
      console.error("Split bill save failed:",e);
      setSyncStatus("offline");
      changed.forEach(ev=>queueWrite("patchEvent",ev.id,ev));
      setPendingWrites(readQueue().length);
    }
  };

  // Edit from a BillRow: re-tag its segment in place, or move it to another
  // account (removed here, appended there) -- both accounts in one local
  // update, same reason as handleSaveTenant.
  const handleUpdateUtilityBill=async(bill,targetAccountId)=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    if(targetAccountId===acct.id){
      save({...acct,billHistory:(acct.billHistory||[]).map(b=>b.id===bill.id?bill:b)});
      return;
    }
    const target=data.events.find(e=>e.id===targetAccountId);
    if(!target)return;
    const changed=[
      {...acct,billHistory:(acct.billHistory||[]).filter(b=>b.id!==bill.id),_saved:true},
      {...target,billHistory:[...(target.billHistory||[]),bill],_saved:true},
    ];
    const newData={...data,events:data.events.map(e=>changed.find(c=>c.id===e.id)||e)};
    setData(newData);
    writeCache(newData);
    setSyncStatus("syncing");
    try{
      await Promise.all(changed.map(ev=>patchEvent(ev.id,ev)));
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
    }catch(e){
      console.error("Move bill failed:",e);
      setSyncStatus("offline");
      changed.forEach(ev=>queueWrite("patchEvent",ev.id,ev));
      setPendingWrites(readQueue().length);
    }
  };

  const handleSaveSplitTemplate=splitTemplate=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    save({...acct,splitTemplate});
  };

  // Tenant overrides live on the rent account (account.tenants[name]); a
  // move-out date with a deposit also upserts the linked deposit-return Task
  // in the main flow (removed again if the move-out is cleared). Account and
  // task go out in one local update -- two save() calls would race on the
  // same stale `data` closure and the second would drop the first.
  const handleSaveTenant=async(name,fields)=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    const prev=(acct.tenants||{})[name]||{};
    const rec={...prev,...fields};
    const existingTask=prev.depositTaskId?data.events.find(e=>e.id===prev.depositTaskId):null;
    let task=null, removeTaskId=null;
    if(rec.moveOut&&rec.depositAmount){
      task={...depositReturnTask({...rec,name},acct,existingTask),id:existingTask?.id||"e_"+uid(),_saved:true};
      rec.depositTaskId=task.id;
    } else if(existingTask){
      removeTaskId=existingTask.id;
      delete rec.depositTaskId;
    }
    const updatedAcct={...acct,tenants:{...(acct.tenants||{}),[name]:rec},_saved:true};
    let events=data.events.map(e=>e.id===acct.id?updatedAcct:e).filter(e=>e.id!==removeTaskId);
    if(task) events=events.some(e=>e.id===task.id)?events.map(e=>e.id===task.id?task:e):[...events,task];
    const newData={...data,events};
    setData(newData);
    writeCache(newData);
    setSyncStatus("syncing");
    try{
      await patchEvent(updatedAcct.id,updatedAcct);
      if(task) await patchEvent(task.id,task);
      if(removeTaskId) await deleteEvent(removeTaskId);
      setSyncStatus("saved");
      setTimeout(()=>setSyncStatus("idle"),2000);
    }catch(e){
      console.error("Tenant save failed:",e);
      setSyncStatus("offline");
      queueWrite("patchEvent",updatedAcct.id,updatedAcct);
      if(task) queueWrite("patchEvent",task.id,task);
      if(removeTaskId) queueWrite("deleteEvent",removeTaskId,null);
      setPendingWrites(readQueue().length);
    }
  };

  const handleDeleteUtilityBill=billId=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    save({...acct,billHistory:(acct.billHistory||[]).filter(b=>b.id!==billId)});
  };

  const handleDeleteUtilityAccount=()=>{
    const acct=data.events.find(e=>e.id===utilityDetailId);
    if(!acct)return;
    deleteItem(acct);
    setUtilityDetailId(null);
  };

  const handleCreateLoyaltyAccount=(loyaltyType,provider)=>{
    const acct={id:"e_"+uid(),type:"loyalty_account",loyaltyType,provider,accountNumber:"",balanceHistory:[],_saved:false};
    save(acct);
    setShowAddLoyaltyAccount(false);
    setLoyaltyDetailId(acct.id);
    setShowAddLoyaltyBalance(true);
  };

  const handleSaveLoyaltyBalance=entry=>{
    const acct=data.events.find(e=>e.id===loyaltyDetailId);
    if(!acct)return;
    const existing=(acct.balanceHistory||[]).some(b=>b.id===entry.id);
    const balanceHistory=existing?acct.balanceHistory.map(b=>b.id===entry.id?entry:b):[...(acct.balanceHistory||[]),entry];
    save({...acct,balanceHistory});
    setShowAddLoyaltyBalance(false);
  };

  const handleDeleteLoyaltyBalance=entryId=>{
    const acct=data.events.find(e=>e.id===loyaltyDetailId);
    if(!acct)return;
    save({...acct,balanceHistory:(acct.balanceHistory||[]).filter(b=>b.id!==entryId)});
  };

  const handleDeleteLoyaltyAccount=()=>{
    const acct=data.events.find(e=>e.id===loyaltyDetailId);
    if(!acct)return;
    deleteItem(acct);
    setLoyaltyDetailId(null);
  };

  if(authState==="loading")return(<div style={{minHeight:"100vh",background:T.bg,display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'DM Mono',monospace",color:T.textLight,fontSize:13}}>loading…</div>);
  if(authState==="unauthed")return <LoginScreen onSignedIn={sess=>{setSession(sess);setAuthState("authed");}}/>;
  if(!data)return(<div style={{minHeight:"100vh",background:T.bg,display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'DM Mono',monospace",color:T.textLight,fontSize:13}}>loading from network — no cached data found…</div>);

  // Sorted by the exact same name each list displays -- the provider
  // name, falling back to the generic type label for an account with no
  // provider set -- so the on-screen order actually matches what's sorted.
  const utilityAccounts=data.events.filter(e=>e.type==="utility_account")
    .sort((a,b)=>(a.provider||UTILITY_TYPE_LABELS[a.utilityType]||"").localeCompare(b.provider||UTILITY_TYPE_LABELS[b.utilityType]||""));
  const utilityDetail=utilityDetailId?data.events.find(e=>e.id===utilityDetailId):null;
  const loyaltyAccounts=data.events.filter(e=>e.type==="loyalty_account")
    .sort((a,b)=>(a.provider||LOYALTY_TYPE_LABELS[a.loyaltyType]||"").localeCompare(b.provider||LOYALTY_TYPE_LABELS[b.loyaltyType]||""));
  const loyaltyDetail=loyaltyDetailId?data.events.find(e=>e.id===loyaltyDetailId):null;

  // Pending access — account exists but not yet shared by owner
  if(data.pendingAccess) return(
    <>
      <style>{FONTS}</style>
      <div style={{minHeight:"100vh",background:T.bg,display:"flex",alignItems:"center",justifyContent:"center",padding:24}}>
        <div style={{maxWidth:340,textAlign:"center"}}>
          <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:28,color:T.header,marginBottom:8}}>LIFEDECK</div>
          <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:32,letterSpacing:".08em"}}>YOUR LIFE. ORGANIZED.</div>
          <div style={{background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:16,padding:"28px 24px"}}>
            <div style={{fontSize:32,marginBottom:16}}>🔐</div>
            <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:16,color:T.text,marginBottom:10}}>Access pending</div>
            <div style={{fontSize:12,color:T.textMid,fontFamily:"'DM Mono',monospace",lineHeight:1.7,marginBottom:20}}>
              Your account is created. The owner has been notified and will share access with you shortly.
            </div>
            <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:20}}>
              Signed in as {session?.email}
            </div>
            <button onClick={()=>{signOut();clearCache();setAuthState("unauthed");setData(null);}}
              style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:10,padding:"10px 24px",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>
              Sign out
            </button>
          </div>
        </div>
      </div>
    </>
  );

  const totalMissing=data.events.reduce((a,e)=>a+getMissing(e).length,0)+data.travelers.reduce((a,t)=>a+getTravelerMissing(t).length,0);
  const tabOn=id=>!(settings?.hiddenTabs||[]).includes(id);
  const view=views.all.find(v=>v.id===viewId)||views.overview;
  // Personal Items is on every view (yours, not a persona's), second, so it's
  // in reach without scrolling the tab row on a phone.
  const viewTabsBase=view.tabs.filter(t=>t!=="items"&&(["brief","dashboard","inbox","documents","aws","inventory","heat"].includes(t)||tabOn(t)));
  const viewTabs=isGuest?viewTabsBase:[...viewTabsBase.slice(0,1),"items",...viewTabsBase.slice(1)];
  const pickView=id=>{
    const v=views.all.find(x=>x.id===id)||views.overview;
    setViewId(v.id);
    setTab(v.kind==="overview"?(settings?.openOn==="timeline"?"dashboard":"brief"):v.tabs[0]);
    window.scrollTo({top:0});
  };
  const pickTab=t=>{
    if(t==="documents"){ setTravelerPopup(data.travelers.find(x=>x.id===view.travelerId)); return; }
    setTab(t);
  };
  const TABS=[
    {id:"dashboard",label:"Timeline"},
    ...(isGuest?[{id:"wishlist",label:"📍 Places"}]:[{id:"notes",label:"📝 Notes"},{id:"metrics",label:"📊 Metrics"}]),
    {id:"watches",label:"👁 Watches"},
    {id:"inbox",label:"📥 Inbox"},
  ].filter(t=>tabOn(t.id));

  return(
    <>
      <style>{FONTS}</style>
      <div style={{minHeight:"100vh",background:isGuest?T.bg:view.tint,transition:"background .2s",color:T.text,fontFamily:"'DM Mono',monospace",maxWidth:480,width:"100%",boxSizing:"border-box",margin:"0 auto",display:"flex",flexDirection:"column"}} onClick={()=>{setShowPdfMenu(false);setShowMoreMenu(false);}}>
        {/* Header */}
        <div data-header style={{padding:"18px 20px 0",background:isGuest?T.bg:view.tint,transition:"background .2s",position:"sticky",top:0,zIndex:10,borderBottom:`1px solid ${T.border}`}}>
          {/* Wraps on a phone: the title and the buttons don't fit one 390px row. */}
          <div style={{display:"flex",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",rowGap:8,columnGap:8,marginBottom:10,minWidth:0}}>
            {isGuest?<div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:22,letterSpacing:"-.02em",color:T.header}}>LIFEDECK</div>
              /* The title is Overview: tap it to come back to everything. */
              :<button onClick={()=>pickView("overview")} aria-pressed={view.kind==="overview"} title="Overview" style={{display:"flex",alignItems:"center",gap:6,background:"none",border:"none",padding:0,cursor:"pointer",fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:22,letterSpacing:"-.02em",color:view.color}}>
                LIFEDECK
                {view.kind!=="overview"&&<span style={{fontFamily:"'DM Mono',monospace",fontWeight:400,fontSize:10,letterSpacing:0,color:T.textMid}}>‹ {view.label}</span>}
                {view.kind!=="overview"&&pendingCount>0&&<span style={{background:T.red,color:"#fff",borderRadius:20,minWidth:15,height:15,fontSize:9,fontFamily:"'DM Mono',monospace",letterSpacing:0,display:"flex",alignItems:"center",justifyContent:"center",padding:"0 4px"}}>{pendingCount}</span>}
              </button>}
            <div style={{display:"flex",gap:6,alignItems:"center"}}>
              <SyncPill status={syncStatus} pendingCount={pendingWrites}/>
              {isGuest&&tab==="dashboard"&&(
                <button onClick={()=>setShowAddEvent(true)} style={{background:T.accent,color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>+ Event</button>
              )}
              <button onClick={isGuest?runAiReview:()=>setAskOpen(true)} title={isGuest?"AI review":"Ask, add an event, review"} style={{background:"linear-gradient(135deg,#6a0dad,#1a5fb4)",color:"#fff",border:"none",borderRadius:8,padding:"6px 14px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>✦ AI</button>
              {!isGuest&&<button onClick={()=>setBedrockOpen(true)} title="Send text straight to Bedrock" style={{background:"#232f3e",color:"#fff",border:"none",borderRadius:8,padding:"6px 12px",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Bedrock</button>}
              <button onClick={()=>setShowSearch(true)} title="Search" style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:34,height:34,fontSize:15,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>🔍</button>
              {/* ⋯ More menu — Share, PDF, Sign out */}
              <div style={{position:"relative"}} onClick={e=>e.stopPropagation()}>
                {isGuest?<button onClick={()=>setShowMoreMenu(m=>!m)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:34,height:34,fontSize:18,cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center"}}>⋯</button>
                  /* You (or whoever's view is open): people live in this menu. */
                  :(()=>{const pv=view.kind==="person"?view:views.people.find(v=>v.self)||views.people[0];const t=pv&&data.travelers.find(x=>x.id===pv.travelerId);
                    return <button onClick={()=>setShowMoreMenu(m=>!m)} title="People, settings, more" style={{position:"relative",background:pv?.tint||T.bgCardAlt,border:`2px solid ${view.kind==="person"?view.color:T.border}`,borderRadius:"50%",width:36,height:36,padding:0,overflow:"hidden",cursor:"pointer",display:"flex",alignItems:"center",justifyContent:"center",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:14,color:pv?.color||T.textMid}}>
                      {t?.photoUrl?<img src={t.photoUrl} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:(t?.name?.[0]||"⋯")}
                    </button>;})()}
                {showMoreMenu&&(
                  <div style={{position:"absolute",right:0,top:42,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:12,boxShadow:"0 4px 20px rgba(15,39,68,.15)",zIndex:50,minWidth:220,maxHeight:"80vh",overflowY:"auto"}}>
                    {!isGuest&&<>
                      {views.people.map(v=>{const t=data.travelers.find(x=>x.id===v.travelerId);return(
                        <button key={v.id} onClick={()=>{setShowMoreMenu(false);pickView(v.id);}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:view.id===v.id?v.tint:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"9px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:v.color,cursor:"pointer",fontWeight:view.id===v.id?500:400}}>
                          <span style={{width:24,height:24,borderRadius:"50%",overflow:"hidden",flexShrink:0,background:v.tint,display:"flex",alignItems:"center",justifyContent:"center",fontSize:11}}>{t?.photoUrl?<img src={t.photoUrl} alt="" style={{width:"100%",height:"100%",objectFit:"cover"}}/>:v.label[0]}</span>
                          {v.self?`Me · ${t?.name?.split(" ")[0]||""}`:t?.name||v.label}
                        </button>);})}
                      <button onClick={()=>{setShowMoreMenu(false);addTraveler();}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`2px solid ${T.border}`,padding:"10px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.textMid,cursor:"pointer"}}>
                        <span style={{width:24,textAlign:"center"}}>+</span> Add person
                      </button>
                    </>}
                    {tabOn("history")&&<button onClick={()=>{setShowMoreMenu(false);setTab("history");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🕘</span> History
                    </button>}
                    {!isGuest&&<button onClick={()=>{setShowMoreMenu(false);setTab("share");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>👥</span> Share access
                    </button>}
                    {!isGuest&&tabOn("utilities")&&<button onClick={()=>{setShowMoreMenu(false);setTab("utilities");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>💵</span> Cash Flow
                    </button>}
                    {!isGuest&&tabOn("cruisecalendar")&&<button onClick={()=>{setShowMoreMenu(false);setTab("cruisecalendar");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🚢</span> Cruise Calendar
                    </button>}
                    {!isGuest&&tabOn("watchlist")&&<button onClick={()=>{setShowMoreMenu(false);setTab("watchlist");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🎬</span> Watch List
                    </button>}
                    {!isGuest&&tabOn("loyalty")&&<button onClick={()=>{setShowMoreMenu(false);setTab("loyalty");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🎫</span> Loyalty / Miles
                    </button>}
                    {!isGuest&&tabOn("labs")&&<button onClick={()=>{setShowMoreMenu(false);setTab("labs");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🧪</span> Labs
                    </button>}
                    {!isGuest&&tabOn("medhistory")&&<button onClick={()=>{setShowMoreMenu(false);setTab("medhistory");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🏥</span> Medical History
                    </button>}
                    {!isGuest&&<button onClick={()=>{setShowMoreMenu(false);setTab("settings");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>⚙</span> Settings
                    </button>}
                    {!isGuest&&<button onClick={()=>{setShowMoreMenu(false);setTab("aws");}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🖥</span> Systems
                    </button>}
                    <button onClick={()=>{setShowMoreMenu(false);handleExportTrip();}} disabled={pdfExporting} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>📄</span> {pdfExporting?"Exporting…":"Upcoming Events PDF"}
                    </button>
                    <button onClick={()=>{setShowMoreMenu(false);handleExportDocs();}} disabled={pdfExporting} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",borderBottom:`1px solid ${T.border}`,padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,cursor:"pointer"}}>
                      <span>🗂</span> Document Wallet PDF
                    </button>
                    <button onClick={()=>{signOut();clearCache();setAuthState("unauthed");setData(null);}} style={{display:"flex",alignItems:"center",gap:10,width:"100%",textAlign:"left",background:"none",border:"none",padding:"12px 16px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.red,cursor:"pointer"}}>
                      <span>↩</span> Sign out ({session?.email?.split("@")[0]})
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          {isGuest?(<>
          {/* Traveler pills — on every tab now that Wallet is gone; this is
              the only way left to reach a traveler's documents/passports. */}
          {(data.travelers.length>0||!isGuest)&&(
            <div style={{display:"flex",gap:8,flexWrap:"wrap",paddingBottom:8}}>
              {data.travelers.map(t=>(
                <div key={t.id} onClick={()=>setTravelerPopup(t)} style={{display:"flex",alignItems:"center",gap:6,background:T.bgCard,border:`1px solid ${T.border}`,borderRadius:20,padding:"3px 10px 3px 4px",cursor:"pointer"}}>
                  <div style={{width:22,height:22,borderRadius:"50%",overflow:"hidden",flexShrink:0,background:T.bgCardAlt,display:"flex",alignItems:"center",justifyContent:"center",fontSize:12}}>
                    {t.photoUrl?<img src={t.photoUrl} style={{width:"100%",height:"100%",objectFit:"cover"}}/>:"👤"}
                  </div>
                  <span style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:11,color:T.text}}>{t.name.split(" ")[0]}</span>
                </div>
              ))}
              {!isGuest&&<button onClick={addTraveler} title="Add traveler" style={{background:T.bgCard,border:`1px dashed ${T.border}`,color:T.textMid,borderRadius:20,width:30,height:30,fontSize:14,cursor:"pointer"}}>+</button>}
            </div>
          )}
          <div style={{display:"flex",gap:0,borderBottom:`2px solid ${T.border}`,overflowX:"auto",scrollbarWidth:"none"}}>
            {TABS.map(t=>(
              <button key={t.id} onClick={()=>setTab(t.id)} style={{background:"none",border:"none",borderBottom:tab===t.id?`2px solid ${T.accent}`:"2px solid transparent",color:tab===t.id?T.accent:T.textLight,padding:"8px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",transition:"all .15s",marginBottom:-2,letterSpacing:".04em",display:"flex",alignItems:"center",gap:5,whiteSpace:"nowrap",flexShrink:0}}>
                {t.label}
                {t.id==="inbox"&&pendingCount>0&&(
                  <span style={{background:T.red,color:"#fff",borderRadius:20,minWidth:16,height:16,fontSize:10,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",justifyContent:"center",padding:"0 4px",lineHeight:1}}>
                    {pendingCount}
                  </span>
                )}
              </button>
            ))}
          </div>
          </>):(<>
          {/* Personas -- one scrolling row of pills (Overview is the title, people are in your photo's menu). */}
          <div style={{display:"flex",gap:6,overflowX:"auto",scrollbarWidth:"none",paddingBottom:8,alignItems:"center"}}>
            {views.personas.map(v=>(
              <button key={v.id} onClick={()=>pickView(v.id)} aria-pressed={view.id===v.id} style={{flexShrink:0,background:view.id===v.id?v.color:"#fff",color:view.id===v.id?"#fff":v.color,border:`1px solid ${view.id===v.id?v.color:v.color+"55"}`,borderRadius:20,padding:"5px 11px",fontFamily:"'DM Mono',monospace",fontWeight:500,fontSize:11,cursor:"pointer",whiteSpace:"nowrap"}}>{v.label}</button>))}
          </div>
          <div style={{display:"flex",gap:0,borderBottom:`2px solid ${T.border}`,overflowX:"auto",scrollbarWidth:"none"}}>
            {viewTabs.map(t=>(
              <button key={t} onClick={()=>pickTab(t)} style={{background:"none",border:"none",borderBottom:tab===t?`2px solid ${view.color}`:"2px solid transparent",color:tab===t?view.color:T.textMid,padding:"8px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",transition:"all .15s",marginBottom:-2,letterSpacing:".04em",display:"flex",alignItems:"center",gap:5,whiteSpace:"nowrap",flexShrink:0,fontWeight:tab===t?500:400}}>
                {TAB_LABELS[t]||t}
                {t==="items"&&itemQuestions>0&&(
                  <span title={`${itemQuestions} open questions`} style={{background:T.orange,color:"#fff",borderRadius:20,minWidth:16,height:16,fontSize:10,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",justifyContent:"center",padding:"0 4px",lineHeight:1}}>
                    {itemQuestions}
                  </span>
                )}
                {t==="inbox"&&pendingCount>0&&(
                  <span style={{background:T.red,color:"#fff",borderRadius:20,minWidth:16,height:16,fontSize:10,fontFamily:"'DM Mono',monospace",display:"flex",alignItems:"center",justifyContent:"center",padding:"0 4px",lineHeight:1}}>
                    {pendingCount}
                  </span>
                )}
              </button>
            ))}
          </div>
          </>)}
        </div>

        {bedrockOpen&&!isGuest&&<BedrockPanel onClose={()=>setBedrockOpen(false)}/>}
        {askOpen&&!isGuest&&<AskPanel key={view.id} view={view} data={data} views={views} settings={settings} onClose={()=>setAskOpen(false)} onOpenInbox={()=>{setAskOpen(false);pickView("overview");setTab("inbox");}} onQueued={refreshPendingCount}
          onManualAdd={()=>{setAskOpen(false);setShowAddEvent(true);}} onReview={()=>{setAskOpen(false);runAiReview();}}
          onDraft={ev=>{setAskOpen(false);const me=data.travelers.find(t=>t.id===settings?.selfTravelerId);const clean=Object.fromEntries(Object.entries(ev).filter(([,x])=>x!==null&&x!==""));
            setEditing({...(me&&["flight","hotel","short_term_rental","car_rental","train","ferry","cruise","bus"].includes(ev.type)?{travelerPassports:[{travelerId:me.id,passportId:me.passports?.[0]?.id||null}]}:{}),...clean,id:"e_"+uid(),_saved:false,_source:"ask"});setFocusField(null);}}/>}

        {/* Content */}
        <div style={{flex:1,padding:"16px 16px 80px",overflowY:"auto"}}>
          {!isGuest&&<ConflictsBanner events={data?.events||[]} onReload={()=>setReloadTick(t=>t+1)}/>}
          {tab==="brief"&&!isGuest&&(()=>{const ti=timelineInputs(data,settings?.draftPlansShown||[],settings?.mediaOnTimeline!==false);return <BriefTab data={data} views={views} settings={settings} pendingCount={pendingCount} timelineEvents={ti.events} people={ti.people}
            coverTargets={{med:Number(settings?.coverMedicalTarget)||50000,evac:Number(settings?.coverEvacTarget)||1000000}} onOpenView={pickView} onOpenTab={t=>setTab(t)} onEdit={openEdit} onSave={save} onAsk={()=>setAskOpen(true)}/>;})()}
          {tab==="brief"&&!isGuest&&<Suspense fallback={null}><ItemsView view="travel"/></Suspense>}
          {/* A person's or persona's Timeline is the same Timeline, filtered
              to what belongs to it; Planner shows every draft plan. */}
          {tab==="dashboard"&&!isGuest&&view.kind==="persona"&&view.tabs.includes("heat")&&<HomeStrip onOpen={openHomeArea} electric={data.events.filter(e=>e.type==="utility_account"&&e.utilityType==="electric")} oil={data.events.find(e=>e.type==="utility_account"&&e.utilityType==="oil")}/>}
          {tab==="dashboard"&&!isGuest&&view.kind==="persona"&&<PersonaMoney view={view} events={data.events} onOpenAccount={id=>setUtilityDetailId(id)}/>}
          {tab==="dashboard"&&<Dashboard key={view.id} data={view.kind==="overview"?data:{...data,events:data.events.filter(e=>inView(view,e))}}
            birthdayIds={view.kind==="person"?[view.travelerId]:view.kind==="persona"?[]:null} placeNotes={placeTips} mediaOnTimeline={settings?.mediaOnTimeline!==false} selfTravelerId={settings?.selfTravelerId}
            shownPlans={view.id==="planner"?[...new Set(data.events.filter(e=>e.draft).map(e=>e.draftPlan))]:settings?.draftPlansShown||[]} coverTargets={{med:Number(settings?.coverMedicalTarget)||50000,evac:Number(settings?.coverEvacTarget)||1000000}} onEdit={openEdit} onFlagClick={openFlag} onAddEvent={()=>setShowAddEvent(true)}
            onViewImage={(url,title)=>setImagePopup({url,title})}
            onViewPassport={pp=>setPassportPopup(pp)}
            onToggleAction={toggleAction}
            onToggleItinerary={toggleItinerary}
            onQuickAdd={quickAddFromAction}
            jumpToDate={jumpToDate}
            onJumped={()=>setJumpToDate(null)}
            onSaveEvent={save}
          />}
          <OfflineBoundary key={tab}><Suspense fallback={null}>
          {tab==="wishlist"&&<WishlistTab items={data.events.filter(e=>e.type==="wishlist")} onEdit={openEdit} onAdd={()=>addEvent("wishlist")}/>}
          {tab==="heat"&&!isGuest&&<HeatTab color={view.color} things={data.events.filter(e=>e.type==="note"&&e.kind==="thing")} electric={data.events.filter(e=>e.type==="utility_account"&&e.utilityType==="electric")} oil={data.events.find(e=>e.type==="utility_account"&&e.utilityType==="oil")} onOpenNote={id=>{setNoteToOpen({id,at:Date.now()});setTab("notes");}}/>}
          {tab==="heat"&&!isGuest&&<Suspense fallback={null}><ItemsView view="home"/></Suspense>}
          {tab==="items"&&!isGuest&&<ItemsTab/>}
          {tab==="inventory"&&!isGuest&&<InventoryTab notes={data.events.filter(e=>e.type==="note")} rentalOnly={view.id==="landlord"} color={view.color}
            onOpen={id=>{setNoteToOpen({id,at:Date.now()});setTab("notes");}}/>}
          {tab==="notes"&&!isGuest&&<NotesTab key={noteToOpen?.at||0} notes={data.events.filter(e=>e.type==="note")} events={data.events} travelers={data.travelers}
            onSave={save} onSaveMany={saveEvents} onDelete={id=>deleteEvents([id])} onOpenRecord={openRecord} onAddReminder={save}
            onViewImage={(url,title)=>setImagePopup({url,title})} openNoteId={noteToOpen?.id}
            connections={settings?.connections} onSaveConnections={saveConnections} onAddWish={()=>addEvent("wishlist")} homeArea={homeFrom(data.events,settings?.selfTravelerId)?.area||""}/>}
          {tab==="history"&&<HistoryTab data={data} onEdit={openEdit} onViewImage={(url,title)=>setImagePopup({url,title})} onToggleAction={toggleAction} onToggleItinerary={toggleItinerary} onViewPassport={pp=>setPassportPopup(pp)} jumpToDate={jumpToDate} onJumped={()=>setJumpToDate(null)} onSaveEvent={save}/>}
          {tab==="utilities"&&!isGuest&&<UtilitiesTab accounts={utilityAccounts} onSelect={a=>setUtilityDetailId(a.id)} onAddAccount={()=>setShowAddUtilityAccount(true)}/>}
          {tab==="utilities"&&!isGuest&&<Suspense fallback={null}><ItemsView view="finance"/></Suspense>}
          {tab==="cruisecalendar"&&!isGuest&&<CruiseCalendarTab events={data.events} travelers={data.travelers} shownPlans={settings?.draftPlansShown||[]}
            onToggleShowPlan={toggleShowPlan} onDeleteEvents={deleteEvents} onAddDraft={addDraftCruise} onEdit={openEdit} onSaveEvent={save}/>}
          {tab==="watchlist"&&!isGuest&&<WatchListTab events={data.events} onTimeline={settings?.mediaOnTimeline!==false} onToggleTimeline={toggleMediaOnTimeline} onEdit={openEdit} onSaveEvent={save} onAdd={()=>addEvent("movie")}/>}
          {tab==="metrics"&&!isGuest&&<MetricsTab persona={view.id} data={data} visas={data.visas||[]} rcl={{shares:Number(settings?.rclShares)||0,cost:Number(settings?.rclCostPerShare)||0}} pendingCount={pendingCount} onEdit={openEdit} onOpenInbox={()=>setTab("inbox")}/>}
          {tab==="labs"&&!isGuest&&<LabsTab events={data.events} onEdit={openEdit} onImportLabs={handleImportLabs}/>}
          {tab==="labs"&&!isGuest&&<Suspense fallback={null}><ItemsView view="health"/></Suspense>}
          {tab==="medhistory"&&!isGuest&&<MedicalHistoryTab events={data.events} onEdit={openEdit}/>}
          {tab==="medhistory"&&!isGuest&&<Suspense fallback={null}><ItemsView view="health"/></Suspense>}
          {tab==="loyalty"&&!isGuest&&<LoyaltyTab accounts={loyaltyAccounts} travelers={data.travelers} selfTravelerId={settings?.selfTravelerId} onSelect={a=>setLoyaltyDetailId(a.id)} onAddAccount={()=>setShowAddLoyaltyAccount(true)}/>}
          {tab==="watches"&&!isGuest&&<WatchesTab watches={watches} onAdd={()=>{setEditingWatch(null);setShowWatchEditor(true);}} onEdit={w=>{setEditingWatch(w);setShowWatchEditor(true);}} onDelete={handleDeleteWatch} onToggle={handleToggleWatch} onRunNow={handleRunWatch}/>}
          </Suspense></OfflineBoundary>
          {tab==="inbox"&&!isGuest&&<PendingApprovals apiUrl={import.meta.env.VITE_API_URL?.replace(/\/$/,"")} getAuthHeader={async()=>({"Authorization":`Bearer ${await getIdToken()}`,"Content-Type":"application/json"})} utilityAccounts={data?.events.filter(e=>e.type==="utility_account")||[]} loyaltyAccounts={data?.events.filter(e=>e.type==="loyalty_account")||[]} membershipCards={data?.events.filter(e=>e.type==="document"&&e.docType==="Membership Card")||[]} onApproved={()=>loadData().then(async r=>{const h=await hydrateImageUrls(r);setData(h);writeCache(h);})} onChanged={refreshPendingCount}/>}
        {tab==="share"&&(
          <div style={{padding:"0 0 40px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>👥 Share access</div>
                <button onClick={()=>setTab("dashboard")} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
              </div>
              <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:16}}>
                Guests see your timeline in read-only mode. They need to sign up at the app URL first.
              </div>

              {/* Current guests */}
              {shares.length>0&&(
                <div style={{marginBottom:16}}>
                  {shares.map(s=>(
                    <div key={s.guestUserId} style={{display:"flex",alignItems:"center",justifyContent:"space-between",background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:10,padding:"10px 14px",marginBottom:8}}>
                      <div>
                        <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text}}>{s.guestName}</div>
                        <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>{s.guestEmail} · read only</div>
                      </div>
                      <button onClick={()=>handleRemoveShare(s.guestUserId)} style={{background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:7,padding:"4px 10px",fontSize:11,fontFamily:"'DM Mono',monospace",cursor:"pointer"}}>remove</button>
                    </div>
                  ))}
                </div>
              )}

              {/* Add guest */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:"14px"}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Invite someone</div>
                <input value={shareEmail} onChange={e=>setShareEmail(e.target.value)} placeholder="Email address" style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8}}/>
                <input value={shareName} onChange={e=>setShareName(e.target.value)} placeholder="Their name (optional)" style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:8}}/>
                {shareError&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:8}}>{shareError}</div>}
                <button onClick={handleAddShare} disabled={shareLoading} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>
                  {shareLoading?"Adding…":"+ Add guest"}
                </button>
              </div>

              <div style={{marginTop:12,fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textAlign:"center"}}>
                Share URL: {window.location.origin}
              </div>
          </div>
        )}
        {tab==="settings"&&settings&&(
          <div style={{padding:"0 0 40px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>⚙ Settings</div>
                <button onClick={()=>setTab("dashboard")} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
              </div>

              {/* Where the app opens, and which personas show in the picker. */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>Open on</div>
                <div style={{display:"flex",gap:8,marginBottom:14}}>
                  {[["brief","Brief"],["timeline","Timeline"]].map(([k,l])=>{const on=(settings.openOn||"brief")===k;return(
                    <button key={k} onClick={()=>setOpenOn(k)} style={{flex:1,background:on?T.header:"#fff",color:on?"#fff":T.text,border:`1px solid ${on?T.header:T.border}`,borderRadius:8,padding:"8px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>{l}</button>);})}
                </div>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>Personas</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                  Roles you play. Switch off ones you don't need; their items still show in Overview.
                </div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px 12px"}}>
                  {PERSONAS.map(p=>{const hidden=(settings.personas||[]).some(x=>x.id===p.id&&x.hidden);return(
                    <label key={p.id} style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",minWidth:0}}>
                      <input type="checkbox" checked={!hidden} onChange={()=>togglePersonaHidden(p.id)} style={{width:15,height:15,accentColor:p.color,cursor:"pointer",flexShrink:0}}/>
                      <span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:p.color}}>{p.label}</span>
                    </label>);})}
                </div>
              </div>

              {/* Which tabs show in the tab bar and the ⋯ menu. */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>Tabs</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                  Switch off tabs you don't use. Timeline, Inbox, Settings and Systems always show.
                </div>
                <div style={{display:"grid",gridTemplateColumns:"1fr 1fr",gap:"6px 12px"}}>
                  {OPTIONAL_TABS.map(t=>(
                    <label key={t.id} style={{display:"flex",alignItems:"center",gap:8,cursor:"pointer",minWidth:0}}>
                      <input type="checkbox" checked={tabOn(t.id)} onChange={()=>toggleTabHidden(t.id)}
                        style={{width:15,height:15,accentColor:T.accent,cursor:"pointer",flexShrink:0}}/>
                      <span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:T.text,whiteSpace:"nowrap",overflow:"hidden",textOverflow:"ellipsis"}}>{t.icon} {t.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* Who the owner is among the travelers -- Home for timeline
                  transfer cards (their license address), the default
                  traveler on new bookings and on "owner" inbox items. */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>This is me</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                  Your traveler. Home is the address on their driver's license, and they're the default traveler on your own bookings.
                </div>
                <select value={settings.selfTravelerId||""}
                  onChange={async e=>{
                    const next={...settings,selfTravelerId:e.target.value||null};
                    setSettings(next);
                    try{ const res=await updateSettings(next); setSettings(res.settings); }
                    catch(err){ setSettingsError(err.message||"Could not save. Try again."); }
                  }}
                  style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}>
                  <option value="">— not set —</option>
                  {data.travelers.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
                </select>
                {settings.selfTravelerId&&(()=>{
                  const h=homeFrom(data.events,settings.selfTravelerId);
                  return <div style={{fontSize:10,color:h?T.textMid:T.yellow,fontFamily:"'DM Mono',monospace",marginTop:8}}>{h?`🏠 Home: ${h.full}`:"No driver's license with an address on file for them — Home will be unknown."}</div>;
                })()}
              </div>

              {/* Travel medical cover standard -- what each trip's 🛡 line on
                  the Timeline checks a Travel Insurance policy against. */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>🛡 Travel medical cover</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                  Minimum a Travel Insurance policy should have for trips abroad or on a cruise. Trip cost is self-insured.
                </div>
                <div style={{display:"flex",gap:10}}>
                  {[["coverMedicalTarget","Medical ($)",50000],["coverEvacTarget","Evacuation ($)",1000000]].map(([k,l,def])=>(
                    <div key={k} style={{flex:1}}>
                      <label style={{display:"block",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>{l}</label>
                      <input type="number" min="0" value={settings[k]??def} onChange={e=>setSettings(s=>({...s,[k]:parseInt(e.target.value)||0}))}
                        onBlur={handleSaveSettings}
                        style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
                    </div>
                  ))}
                </div>
              </div>

              {/* RCL shares behind the shareholder onboard credit (Metrics). */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:6}}>📈 RCL shares</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                  The shares behind the shareholder onboard credit -- Metrics sets the credit against their cost.
                </div>
                <div style={{display:"flex",gap:10}}>
                  {[["rclShares","Shares",1],["rclCostPerShare","Cost per share ($)",0.01]].map(([k,l,step])=>(
                    <div key={k} style={{flex:1}}>
                      <label style={{display:"block",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>{l}</label>
                      <input type="number" min="0" step={step} value={settings[k]??""} onChange={e=>setSettings(s=>({...s,[k]:e.target.value===""?null:Number(e.target.value)}))}
                        onBlur={handleSaveSettings}
                        style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none"}}/>
                    </div>
                  ))}
                </div>
              </div>

              {/* Escalation thresholds */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Escalation email failsafe</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                  If an item is still unresolved past these thresholds, LifeDeck emails you directly — a backstop in case the calendar reminder gets missed.
                </div>
                <label style={{display:"block",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>Pending inbox item unresolved for (hours)</label>
                <input type="number" min="1" value={settings.pendingApprovalEscalationHours}
                  onChange={e=>setSettings(s=>({...s,pendingApprovalEscalationHours:parseInt(e.target.value)||0}))}
                  style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:10}}/>
                <label style={{display:"block",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>Action overdue by (hours)</label>
                <input type="number" min="1" value={settings.actionOverdueEscalationHours}
                  onChange={e=>setSettings(s=>({...s,actionOverdueEscalationHours:parseInt(e.target.value)||0}))}
                  style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,outline:"none",marginBottom:10}}/>
                {settingsError&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:8}}>{settingsError}</div>}
                <button onClick={handleSaveSettings} disabled={settingsSaving} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>
                  {settingsSaving?"Saving…":"Save thresholds"}
                </button>
              </div>

              {/* Bedrock model migration -- only rendered when the daily
                  check has something to review (current model isn't ACTIVE) */}
              {modelMigration&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${modelMigration.status==="pending"?T.redBorder:T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                  <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>⚠ Bedrock model migration</div>
                  <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                    <strong>{modelMigration.currentModelName||modelMigration.currentModelId}</strong> is now <strong>{modelMigration.currentLifecycleStatus}</strong>
                    {modelMigration.endOfLifeTime&&` — end of life ${modelMigration.endOfLifeTime.slice(0,10)}`}.
                  </div>
                  {modelMigration.candidateModelName?(
                    <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                      Suggested replacement: <strong>{modelMigration.candidateModelName}</strong> ({modelMigration.candidateModelId}) — AWS doesn't certify a successor, this is a same-tier/newest-ACTIVE guess. Suggested switch-by date: <strong>{modelMigration.suggestedEffectiveDate}</strong>.
                    </div>
                  ):(
                    <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:10}}>No same-tier ACTIVE replacement found yet.</div>
                  )}
                  <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:10}}>
                    Approving only records the decision — it does not switch the model. Replay-test the replacement and switch it in Systems → AI models.
                  </div>
                  {modelMigration.status==="pending"?(
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={handleApproveModelMigration} disabled={modelMigrationBusy} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Approve</button>
                      <button onClick={handleDismissModelMigration} disabled={modelMigrationBusy} style={{flex:1,background:"#fff",border:`1px solid ${T.border}`,color:T.text,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Dismiss</button>
                    </div>
                  ):(
                    <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace"}}>
                      {modelMigration.status==="approved"?"Approved":"Dismissed"} {modelMigration.decidedAt?new Date(modelMigration.decidedAt).toLocaleDateString():""}
                      {modelMigration.status==="approved"&&" — switch it in Systems → AI models."}
                    </div>
                  )}
                </div>
              )}

              {/* Travel entry rules */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Travel entry rules</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                  Which destinations trigger the ETIAS / UK ETA reminders. Edit this when a real rule changes (e.g. a passport country loses an exemption) — it's the one place both new bookings and "Re-check existing trips" below read from.
                </div>
                {[
                  {key:"schengenCountries",label:"Schengen countries (ETIAS applies here)"},
                  {key:"etiasExemptExtra",label:"Also ETIAS-exempt (EU, non-Schengen)"},
                  {key:"ukEtaExemptCountries",label:"UK ETA-exempt passport countries"},
                  {key:"ukDestKeywords",label:"Destination keywords that mean \"UK\""},
                ].map(({key,label})=>(
                  <div key={key} style={{marginBottom:10}}>
                    <label style={{display:"block",fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4}}>{label}</label>
                    <textarea rows={2} value={(travelRules[key]||[]).join(", ")}
                      onChange={e=>setTravelRules(r=>({...r,[key]:e.target.value.split(",").map(s=>s.trim().toLowerCase()).filter(Boolean)}))}
                      style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,color:T.text,outline:"none",resize:"vertical"}}/>
                  </div>
                ))}
                <button onClick={handleSaveTravelRules} disabled={travelRulesSaving} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",marginBottom:8}}>
                  {travelRulesSaving?"Saving…":"Save travel rules"}
                </button>
                <button onClick={handleReevaluateTravelRules} disabled={travelRulesSaving} style={{width:"100%",background:"#fff",border:`1px solid ${T.border}`,color:T.text,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>
                  {travelRulesSaving?"Checking…":"Re-check existing trips now"}
                </button>
                {reevaluateResult&&(
                  <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginTop:10}}>
                    Checked {reevaluateResult.checked} upcoming trip{reevaluateResult.checked===1?"":"s"}.{" "}
                    {reevaluateResult.patched>0
                      ? `Added new reminders to ${reevaluateResult.patched}: ${reevaluateResult.patchedEvents.map(e=>e.title).join(", ")}.`
                      : "Nothing new to add — everything's already covered."}
                  </div>
                )}
              </div>

              {/* Calendar feed */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Calendar sync</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                  Subscribe to this link in your calendar app to see due-action reminders and inbox items alongside your other events. Works best in Apple Calendar — Google Calendar has weaker support for alerts on subscribed feeds.
                </div>
                {icalFeedUrl?(
                  <>
                    <input readOnly value={icalFeedUrl} onFocus={e=>e.target.select()} style={{width:"100%",boxSizing:"border-box",background:"#fff",border:`1px solid ${T.border}`,borderRadius:8,padding:"9px 12px",fontFamily:"'DM Mono',monospace",fontSize:11,color:T.text,outline:"none",marginBottom:10}}/>
                    <div style={{display:"flex",gap:8}}>
                      <button onClick={()=>navigator.clipboard.writeText(icalFeedUrl)} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Copy link</button>
                      <button onClick={()=>handleGenerateOrRegenerateLink(true)} disabled={settingsSaving} style={{flex:1,background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Regenerate</button>
                    </div>
                  </>
                ):(
                  <button onClick={()=>handleGenerateOrRegenerateLink(false)} disabled={settingsSaving} style={{width:"100%",background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>
                    {settingsSaving?"Generating…":"Generate calendar link"}
                  </button>
                )}
              </div>

              {/* Local backup */}
              <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Backup &amp; restore</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                  Export a local copy of all your events and travelers as a file you keep yourself — a fallback if the app or its cache is ever unavailable. Importing restores from that file and syncs it to the server once you're online.
                </div>
                {importError&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:8}}>{importError}</div>}
                <div style={{display:"flex",gap:8}}>
                  <button onClick={handleExportBackup} style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Export backup</button>
                  <button onClick={()=>importInputRef.current?.click()} style={{flex:1,background:T.bgCard,border:`1px solid ${T.border}`,color:T.text,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer"}}>Import backup</button>
                  <input ref={importInputRef} type="file" accept="application/json" onChange={handleImportFile} style={{display:"none"}}/>
                </div>
              </div>
          </div>
        )}
        {tab==="aws"&&(
          <div style={{padding:"0 0 40px"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>🖥 Systems</div>
                <button onClick={()=>{closeAwsPanel();setTab("dashboard");}} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
              </div>
              <BedrockUsageCard/>
              <BackupsCard/>
              <RecoveryKeysCard/>
              <IdentityReviewCard/>
              <Suspense fallback={null}><ItemsView view="systems"/></Suspense>
              <AiModelsCard/>

              {backupConfigured!==false&&<div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Backup workstation (EC2)</div>
                <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                  The remote failover instance for the home Mac Mini — start it to work from a browser/phone when the Mini's unreachable or slow, or just to test. This is a standing control, unlike the offline-alert email's link, which expires after 48 hours.
                </div>
                {backupStatusLoading?(
                  <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace",marginBottom:12}}>Checking status…</div>
                ):backupInstanceState&&(
                  <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:6}}>
                    Status: <span style={{fontWeight:700,color:backupInstanceState==="running"?T.green:backupInstanceState==="stopped"?T.textLight:T.yellow}}>{backupInstanceState}</span>
                  </div>
                )}
                {heartbeatInfo&&(()=>{
                  const age=fmtHeartbeatAge(heartbeatInfo.last_seen_at);
                  const muted=heartbeatInfo.muted_indefinitely||(heartbeatInfo.muted_until&&new Date(heartbeatInfo.muted_until)>new Date());
                  return(
                    <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:12}}>
                      Mini last seen: <span style={{fontWeight:700,color:age.stale?T.yellow:heartbeatInfo.overloaded?T.orange:T.green}}>{age.text}</span>
                      {heartbeatInfo.overloaded&&<span style={{marginLeft:6,color:T.orange}}>· overloaded{heartbeatInfo.load_1m!=null&&heartbeatInfo.cpu_count?` (load ${heartbeatInfo.load_1m}/${heartbeatInfo.cpu_count})`:""}</span>}
                      {muted&&<span style={{marginLeft:6,color:T.textLight}}>· alerts muted{heartbeatInfo.muted_indefinitely?"":` until ${new Date(heartbeatInfo.muted_until).toLocaleString()}`}</span>}
                    </div>
                  );
                })()}
                {backupActionError&&<div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:8}}>{backupActionError}</div>}
                <div style={{display:"flex",gap:8}}>
                  <button onClick={()=>handleBackupInstanceAction("start")} disabled={backupActionLoading||backupInstanceState==="running"||backupInstanceState==="pending"}
                    style={{flex:1,background:T.accent,color:"#fff",border:"none",borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",opacity:(backupActionLoading||backupInstanceState==="running"||backupInstanceState==="pending")?0.5:1}}>
                    {backupActionLoading?"Working…":"Start"}
                  </button>
                  <button onClick={()=>handleBackupInstanceAction("stop")} disabled={backupActionLoading||backupInstanceState==="stopped"||backupInstanceState==="stopping"}
                    style={{flex:1,background:T.redBg,border:`1px solid ${T.redBorder}`,color:T.red,borderRadius:10,padding:"11px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,cursor:"pointer",opacity:(backupActionLoading||backupInstanceState==="stopped"||backupInstanceState==="stopping")?0.5:1}}>
                    {backupActionLoading?"Working…":"Stop"}
                  </button>
                </div>
                {backupInstanceId&&<a href={`https://console.aws.amazon.com/ec2/home#ConnectToInstance:instanceId=${backupInstanceId}`} target="_blank" rel="noopener noreferrer"
                  style={{display:"block",marginTop:10,fontSize:11,color:T.accent,fontFamily:"'DM Mono',monospace",textAlign:"center",textDecoration:"none"}}>
                  Connect via Session Manager →
                </a>}
                {heartbeatInfo&&(
                  <div style={{marginTop:12,paddingTop:12,borderTop:`1px solid ${T.border}`}}>
                    <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:8}}>Offline alerts</div>
                    {(heartbeatInfo.muted_indefinitely||(heartbeatInfo.muted_until&&new Date(heartbeatInfo.muted_until)>new Date()))?(
                      <button onClick={()=>handleMuteAction(null)} disabled={backupActionLoading}
                        style={{width:"100%",background:T.bgCard,border:`1px solid ${T.border}`,color:T.text,borderRadius:10,padding:"9px 0",fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:12,cursor:"pointer",opacity:backupActionLoading?0.5:1}}>
                        {backupActionLoading?"Working…":"Unmute"}
                      </button>
                    ):(
                      <div style={{display:"flex",gap:6,flexWrap:"wrap"}}>
                        {[{label:"1h",hours:1},{label:"4h",hours:4},{label:"24h",hours:24}].map(o=>(
                          <button key={o.label} onClick={()=>handleMuteAction({duration_hours:o.hours})} disabled={backupActionLoading}
                            style={{flex:1,minWidth:50,background:T.bgCard,border:`1px solid ${T.border}`,color:T.text,borderRadius:8,padding:"7px 0",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",opacity:backupActionLoading?0.5:1}}>
                            {o.label}
                          </button>
                        ))}
                        <button onClick={()=>handleMuteAction({indefinite:true})} disabled={backupActionLoading}
                          style={{flex:1,minWidth:90,background:T.bgCard,border:`1px solid ${T.border}`,color:T.text,borderRadius:8,padding:"7px 0",fontFamily:"'DM Mono',monospace",fontSize:11,cursor:"pointer",opacity:backupActionLoading?0.5:1}}>
                          Indefinitely
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>}
              {resourceDashboardLoading&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Loading resource dashboard…</div>
                </div>
              )}
              {resourceDashboardError&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{resourceDashboardError}</div>
                </div>
              )}
              {resourceDashboard&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Resources (account-wide)</div>

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:6}}>Devices</div>
                  {resourceDashboard.devices.length===0&&<div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No devices reporting yet.</div>}
                  {resourceDashboard.devices.map(d=>{
                    const age=fmtHeartbeatAge(d.last_seen_at);
                    return(
                      <div key={d.device_id} style={{marginBottom:4}}>
                        <div style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",display:"flex",justifyContent:"space-between",gap:8}}>
                          <span>{d.device_id}</span>
                          <span style={{textAlign:"right"}}>
                            <span style={{color:age.stale?T.yellow:d.overloaded?T.orange:T.green,fontWeight:700}}>{age.text}</span>
                            {d.overloaded&&<span style={{color:T.orange}}>{` · overloaded${d.load_1m!=null&&d.cpu_count?` (${d.load_1m}/${d.cpu_count})`:""}`}</span>}
                            {d.status&&<span style={{color:/battery \d+% since|not detected/.test(d.status)?T.red:T.textMid}}>{` · ${d.status}`}</span>}
                            {d.cpu_used_pct!=null&&` · cpu ${d.cpu_used_pct}%${d.cpu_error?` (stale: ${d.cpu_error})`:""}`}
                            {d.disk_used_pct!=null&&` · disk ${d.disk_used_pct}% used${d.disk_error?` (stale: ${d.disk_error})`:""}`}
                            {d.mem_used_pct!=null&&` · mem ${d.mem_used_pct}% used${d.mem_error?` (stale: ${d.mem_error})`:""}`}
                            {d.recent_errors?.length>0&&` · ${d.recent_errors.length} error${d.recent_errors.length===1?"":"s"}`}
                            {d.routine_errors>0&&<span style={{color:T.textLight}}>{` · ${d.routine_errors} routine`}</span>}
                          </span>
                        </div>
                        {/* Device event history, newest first (UPS power out/back) */}
                        {d.events?.length>0&&(
                          <div style={{margin:"3px 0 6px 10px",paddingLeft:8,borderLeft:`2px solid ${T.border}`}}>
                            {d.events.map((e,i)=>(
                              <div key={i} style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",lineHeight:1.5,wordBreak:"break-word"}}>{e}</div>
                            ))}
                          </div>
                        )}
                        {/* Router log lines containing "error"/"fail", newest first */}
                        {d.recent_errors?.length>0&&(
                          <div style={{margin:"3px 0 6px 10px",paddingLeft:8,borderLeft:`2px solid ${T.border}`}}>
                            {d.recent_errors.map((e,i)=>(
                              <div key={i} style={{fontSize:10,color:T.red,fontFamily:"'DM Mono',monospace",lineHeight:1.5,wordBreak:"break-word"}}>{e}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6}}>Lambda errors (7d, {resourceDashboard.lambdas.length} functions)</div>
                  {resourceDashboard.lambdas.filter(l=>l.errors7d>0).length===0
                    ? <div style={{fontSize:11,color:T.green,fontFamily:"'DM Mono',monospace"}}>✓ No errors</div>
                    : resourceDashboard.lambdas.filter(l=>l.errors7d>0).map(l=>(
                        <div key={l.name} style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace",marginBottom:4,display:"flex",justifyContent:"space-between",gap:8}}>
                          <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{l.name}</span>
                          <span style={{fontWeight:700,flexShrink:0}}>{l.errors7d}</span>
                        </div>
                      ))
                  }

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6}}>S3 storage — top 10 by size (of {resourceDashboard.buckets.length})</div>
                  {[...resourceDashboard.buckets].sort((a,b)=>(b.sizeBytes||0)-(a.sizeBytes||0)).slice(0,10).map(b=>(
                    <div key={b.name} style={{fontSize:11,color:T.textMid,fontFamily:"'DM Mono',monospace",marginBottom:4,display:"flex",justifyContent:"space-between",gap:8}}>
                      <span style={{overflow:"hidden",textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{b.name}</span>
                      <span style={{flexShrink:0}}>{fmtBytes(b.sizeBytes)}</span>
                    </div>
                  ))}
                </div>
              )}
              <DemoVisitsCard/>
              {/* Wanderbooks traffic — queries the
                  human_traffic/finance_page_traffic Athena views the
                  standalone cdk/analytics/cloudfront-athena-analytics.yaml
                  CFT creates over CloudFront's own access logs. Same
                  fetch-lazily-per-Settings-open pattern as the two sections
                  above, plus a days-window filter that refetches on change. */}
              {wanderbooksStatsLoading&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Loading Wanderbooks stats…</div>
                </div>
              )}
              {wanderbooksStatsError&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontSize:11,color:T.red,fontFamily:"'DM Mono',monospace"}}>{wanderbooksStatsError}</div>
                </div>
              )}
              {wanderbooksStats&&wanderbooksStats.configured!==false&&(
                <div style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,borderRadius:12,padding:14,marginTop:16}}>
                  <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:13,color:T.text,marginBottom:10}}>Wanderbooks{wanderbooksStats.siteHost?` (${wanderbooksStats.siteHost})`:""}</div>

                  <div style={{display:"flex",gap:6,marginBottom:14}}>
                    {[{label:"7d",days:7},{label:"30d",days:30},{label:"90d",days:90}].map(o=>(
                      <button key={o.days} onClick={()=>handleWanderbooksDaysChange(o.days)}
                        style={{flex:1,background:wanderbooksDays===o.days?T.accent:T.bgCard,color:wanderbooksDays===o.days?"#fff":T.text,border:`1px solid ${T.border}`,borderRadius:8,padding:"6px 0",fontFamily:"'DM Mono',monospace",fontSize:11,fontWeight:700,cursor:"pointer"}}>
                        {o.label}
                      </button>
                    ))}
                  </div>

                  <div style={{display:"flex",gap:10,marginBottom:16}}>
                    <div style={{flex:1}}>
                      <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Visits</div>
                      <div style={{...NUM_FONT,fontSize:22,color:T.text}}>{wanderbooksStats.summary.total}</div>
                    </div>
                    <div style={{flex:1}}>
                      <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Unique visitors</div>
                      <div style={{...NUM_FONT,fontSize:22,color:T.text}}>{wanderbooksStats.summary.unique_visitors}</div>
                    </div>
                    <div style={{flex:1}}>
                      <div style={{fontSize:9,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em"}}>Finance page</div>
                      <div style={{...NUM_FONT,fontSize:22,color:T.text}}>{wanderbooksStats.finance_page.total}</div>
                    </div>
                  </div>

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginBottom:4}}>Visits over time</div>
                  {wanderbooksStats.visits_over_time.length===0
                    ? <div style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>No traffic in this window.</div>
                    : <WanderbooksVisitsChart daily={wanderbooksStats.visits_over_time}/>
                  }

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6}}>{wanderbooksStats.top_adventures?"Visits by adventure":"Top pages"}</div>
                  {wanderbooksStats.top_adventures
                    ? <WanderbooksAdventureList rows={wanderbooksStats.top_adventures}/>
                    : <WanderbooksRankedList rows={wanderbooksStats.top_pages} labelKey="page" countKey="visits" emptyText="No page views in this window."/>}

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6}}>Referrer / source</div>
                  <WanderbooksRankedList rows={wanderbooksStats.top_referrers} labelKey="source" countKey="visits" emptyText="No referrer data in this window."/>

                  <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",textTransform:"uppercase",letterSpacing:".08em",marginTop:14,marginBottom:6}}>X / LinkedIn traffic</div>
                  <WanderbooksRankedList
                    rows={wanderbooksStats.social_utm.map(r=>({...r,label:`${r.platform}${r.utm_campaign!=="(none)"?" · "+r.utm_campaign:""}`}))}
                    labelKey="label" countKey="visits" emptyText="No X/LinkedIn traffic detected in this window."
                  />
                </div>
              )}
          </div>
        )}
        </div>

        {showAddEvent&&<AddEventPicker onSelect={addEvent} onClose={()=>setShowAddEvent(false)}/>}
        {showSearch&&<SearchPanel events={data.events} travelers={data.travelers} onClose={()=>setShowSearch(false)} onJump={handleSearchJump}/>}
        {showWatchEditor&&<WatchEditor watch={editingWatch} onClose={()=>{setShowWatchEditor(false);setEditingWatch(null);}} onSave={handleSaveWatch}/>}
        {showAddUtilityAccount&&<AddUtilityAccountDrawer onClose={()=>setShowAddUtilityAccount(false)} onCreate={handleCreateUtilityAccount}/>}
        {utilityDetail&&!showAddUtilityBill&&<UtilityAccountDetail account={utilityDetail} onClose={()=>setUtilityDetailId(null)} onAddBill={()=>setShowAddUtilityBill(true)} onDeleteBill={handleDeleteUtilityBill} onDeleteAccount={handleDeleteUtilityAccount} onViewImage={(url,title)=>setImagePopup({url,title})} onSaveTenant={handleSaveTenant} accounts={data.events.filter(e=>e.type==="utility_account")} onSaveSplitTemplate={handleSaveSplitTemplate} onUpdateBill={handleUpdateUtilityBill} onUpdate={fields=>save({...utilityDetail,...fields})}/>}
        {utilityDetail&&showAddUtilityBill&&<AddBillDrawer account={utilityDetail} onClose={()=>setShowAddUtilityBill(false)} onSave={handleSaveUtilityBill}/>}
        {showAddLoyaltyAccount&&<AddLoyaltyAccountDrawer onClose={()=>setShowAddLoyaltyAccount(false)} onCreate={handleCreateLoyaltyAccount}/>}
        {loyaltyDetail&&!showAddLoyaltyBalance&&<LoyaltyAccountDetail account={loyaltyDetail} onClose={()=>setLoyaltyDetailId(null)} onAddBalance={()=>setShowAddLoyaltyBalance(true)} onDeleteBalance={handleDeleteLoyaltyBalance} onDeleteAccount={handleDeleteLoyaltyAccount} onUpdate={fields=>save({...loyaltyDetail,...fields})}/>}
        {loyaltyDetail&&showAddLoyaltyBalance&&<AddBalanceDrawer account={loyaltyDetail} onClose={()=>setShowAddLoyaltyBalance(false)} onSave={handleSaveLoyaltyBalance}/>}
        {editing&&<EditDrawer target={editing} focusField={focusField} onClose={()=>setEditing(null)} onSave={save} onDelete={deleteItem} allTravelers={data?.travelers||[]} allEvents={data?.events||[]} onReplaceChildEvents={replaceChildEvents}/>}

        {/* Guest banner */}
        {isGuest&&(
          <div style={{position:"fixed",bottom:0,left:0,right:0,zIndex:100,background:"linear-gradient(135deg,#6a0dad,#1a5fb4)",padding:"10px 16px",display:"flex",alignItems:"center",justifyContent:"center",gap:8}}>
            <span style={{fontSize:12,color:"#fff",fontFamily:"'DM Mono',monospace"}}>👁 Viewing {ownerName}'s LifeDeck — read only</span>
          </div>
        )}

        {/* Share panel */}
        {/* Settings panel */}
        {aiPanel&&(
          <div style={{position:"fixed",inset:0,zIndex:200,display:"flex",flexDirection:"column"}} onClick={()=>setAiPanel(false)}>
            <div style={{flex:1,background:"rgba(15,39,68,.5)",backdropFilter:"blur(4px)"}}/>
            <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:"20px 20px 0 0",padding:"20px 20px 40px",maxHeight:"75vh",overflowY:"auto",boxShadow:"0 -4px 30px rgba(15,39,68,.2)"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:16}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:800,fontSize:16,color:T.text}}>✦ AI Review</div>
                <button onClick={()=>setAiPanel(false)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:30,height:30,cursor:"pointer",fontSize:14}}>✕</button>
              </div>
              {aiLoading&&(
                <div style={{display:"flex",flexDirection:"column",alignItems:"center",padding:"30px 0",gap:12}}>
                  <div style={{width:32,height:32,border:`3px solid ${T.border}`,borderTop:`3px solid ${T.accent}`,borderRadius:"50%",animation:"spin 1s linear infinite"}}/>
                  <div style={{fontSize:12,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Analyzing your data with Claude…</div>
                  <ElapsedTimer/>
                  <style>{`@keyframes spin{to{transform:rotate(360deg)}}`}</style>
                </div>
              )}
              {aiResult&&!aiLoading&&(
                <div>
                  <div style={{whiteSpace:"pre-wrap",fontFamily:"'DM Mono',monospace",fontSize:12,color:T.text,lineHeight:1.7,background:T.bgCardAlt,borderRadius:10,padding:"14px 16px",border:`1px solid ${T.border}`}}>
                    {aiResult.review}
                  </div>
                  {aiResult.generatedAt&&(
                    <div style={{fontSize:10,color:T.textLight,fontFamily:"'DM Mono',monospace",marginTop:10,textAlign:"right"}}>
                      Generated {new Date(aiResult.generatedAt).toLocaleTimeString()} · powered by Amazon Bedrock
                    </div>
                  )}
                  <button onClick={runAiReview} style={{marginTop:14,width:"100%",background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:10,padding:"10px 0",fontFamily:"'DM Mono',monospace",fontSize:12,cursor:"pointer"}}>↻ Run again</button>
                </div>
              )}
            </div>
          </div>
        )}
        {imagePopup&&<ImagePopup url={imagePopup.url} title={imagePopup.title} onClose={()=>setImagePopup(null)}/>}
        {travelerPopup&&<TravelerPopup traveler={travelerPopup} events={data.events} onClose={()=>setTravelerPopup(null)} onViewImage={(url,title)=>setImagePopup({url,title})} onEdit={isGuest?null:openEdit} onFlagClick={isGuest?null:openFlag}/>}
        {passportPopup&&(
          <div style={{position:"fixed",inset:0,zIndex:300,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:"rgba(15,39,68,.85)",backdropFilter:"blur(6px)"}} onClick={()=>setPassportPopup(null)}>
            <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:16,padding:20,maxWidth:"90vw",width:360,boxShadow:"0 8px 40px rgba(15,39,68,.3)"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:15,color:T.text}}>
                  {COUNTRY_FLAGS[passportPopup.country]||"🌐"} {passportPopup.country} Passport
                </div>
                <button onClick={()=>setPassportPopup(null)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:28,height:28,cursor:"pointer",fontSize:13}}>✕</button>
              </div>
              {passportPopup.imageUrl&&(
                <img src={passportPopup.imageUrl} alt="Passport" style={{width:"100%",borderRadius:10,marginBottom:14,border:`1px solid ${T.border}`,maxHeight:"45vh",objectFit:"contain"}}/>
              )}
              <div style={{display:"flex",flexDirection:"column",gap:10}}>
                {passportPopup.number&&(
                  <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                    <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Passport #</span>
                    <CopyBtn text={passportPopup.number}/>
                  </div>
                )}
                {passportPopup.expiry&&<PassportExpiryRow expiry={passportPopup.expiry}/>}
              </div>
            </div>
          </div>
        )}
        {visaPopup&&(
          <div style={{position:"fixed",inset:0,zIndex:300,display:"flex",flexDirection:"column",alignItems:"center",justifyContent:"center",background:"rgba(15,39,68,.85)",backdropFilter:"blur(6px)"}} onClick={()=>setVisaPopup(null)}>
            <div onClick={e=>e.stopPropagation()} style={{background:T.bgCard,borderRadius:16,padding:20,maxWidth:"90vw",width:340,boxShadow:"0 8px 40px rgba(15,39,68,.3)"}}>
              <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",marginBottom:14}}>
                <div style={{fontFamily:"'Syne',sans-serif",fontWeight:700,fontSize:15,color:T.text}}>{visaPopup.country} · {visaPopup.type}</div>
                <button onClick={()=>setVisaPopup(null)} style={{background:T.bgCardAlt,border:`1px solid ${T.border}`,color:T.textMid,borderRadius:8,width:28,height:28,cursor:"pointer",fontSize:13}}>✕</button>
              </div>
              {visaPopup.visaImageUrl&&<img src={visaPopup.visaImageUrl} alt="Visa" style={{width:"100%",borderRadius:10,marginBottom:12,border:`1px solid ${T.border}`}}/>}
              <div style={{display:"flex",flexDirection:"column",gap:8}}>
                <div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}>
                  <span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Status</span>
                  <span style={{fontSize:12,fontFamily:"'Syne',sans-serif",fontWeight:700,color:visaPopup.status==="approved"?T.green:T.orange}}>{visaPopup.status==="approved"?"✅ Approved":"🛂 eVisa required"}</span>
                </div>
                {visaPopup.number&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Visa #</span><CopyBtn text={visaPopup.number}/></div>}
                {visaPopup.expiryDate&&<div style={{display:"flex",justifyContent:"space-between",alignItems:"center"}}><span style={{fontSize:11,color:T.textLight,fontFamily:"'DM Mono',monospace"}}>Expires</span><span style={{fontSize:12,fontFamily:"'DM Mono',monospace",color:T.text}}>{visaPopup.expiryDate}</span></div>}
              </div>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
