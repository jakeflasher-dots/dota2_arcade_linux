// node tests/test_item_tooltip.cjs
// Test row ownership and flow in a minimal model of Valve's shared ability panel.
// These assertions exercise DOM operations, not actual font metrics.
const fs=require("node:fs");
const ts=require("typescript");
const assert=require("node:assert/strict");
const read=file=>fs.readFileSync("addons/outworld_tavern/"+file,"utf8");
const native=read("src/panorama/tavern/native_hud.ts");
const shared=read("src/panorama/shared/armory_ui_shared.ts");
function part(text,begin,until) {
    const start=text.indexOf(begin),end=text.indexOf(until,start);
    assert.ok(start>=0&&end>start,begin);
    return text.slice(start,end).replace(/^export /gm,"");
}
class Panel {
    constructor(id,parent) {
        this.id=id;this.visible=true;this.children=[];this.style={};
        this.actuallayoutwidth=480;this.actuallayoutheight=24;this.actualuiscale_x=1.5;
        if(parent) this.SetParent(parent);
    }
    GetParent(){return this.parent;}
    SetParent(p) {
        if(this.parent) this.parent.children=this.parent.children.filter(c=>c!==this);
        this.parent=p;p.children.push(this);
    }
    FindChild(id){return this.children.find(c=>c.id===id);}
    FindChildTraverse(id) {
        for(const c of this.children) {
            if(c.id===id)return c;
            const found=c.FindChildTraverse(id); if(found)return found;
        }
    }
    BHasClass(flag){return this.flags?.includes(flag)??false;}
    FindChildrenWithClassTraverse(flag){
        return this.children.flatMap(c=>[...(c.BHasClass(flag)?[c]:[]),...c.FindChildrenWithClassTraverse(flag)]);
    }
    Children(){return this.children.slice();}
    GetChild(index){return this.children[index];}
    IsValid(){return true;}
    GetChildCount(){return this.children.length;}
    shift(a,b,n) {
        assert.equal(a.parent,this);assert.equal(b.parent,this);
        this.children.splice(this.children.indexOf(a),1);
        this.children.splice(this.children.indexOf(b)+n,0,a);
    }
    MoveChildBefore(a,b){this.shift(a,b,0);}
    MoveChildAfter(a,b){this.shift(a,b,1);}
}
const root=new Panel("HUD"),pool=new Panel("OtTooltipPool",root);
const xml=read("content/panorama/layout/custom_game/hud_tavern.xml");
const group=new Panel("OtTooltipItemSection",pool),badge=new Panel("OtTooltipCosts",group),text=new Panel("OtTooltipBody",group);
assert.ok(xml.indexOf('id="OtTooltipItemSection"')<xml.indexOf('id="OtTooltipCosts"'));
assert.ok(xml.indexOf('id="OtTooltipCosts"')<xml.indexOf('id="OtTooltipBody"'));
for(const key of ["Stats","Extra","Refund","CostWidth","Skill"]) {
    assert.ok(xml.includes('id="OtTooltip'+key+'"'));
    new Panel("OtTooltip"+key,pool);
}
const ad=new Panel("AbilityDetails",root),core=new Panel("AbilityCoreDetails",ad);
const outer=new Panel("AbilityDescriptionOuterContainer",core);
const inner=new Panel("AbilityDescriptionContainer",outer),cost=new Panel("CurrentItemCosts",outer);
const sale=new Panel("SellPriceLabel",core),timer=new Panel("SellPriceTimeLabel",core);
const buyCost=new Panel("ItemCost",ad),price=new Panel("BuyCostLabel",buyCost),deficit=new Panel("BuyCostDeficit",buyCost);
const row=JSON.parse(read("data/items/shop.json")).items.find(i=>i.itemName==="item_overwhelming_blink");
const base={AbilityCastRange:1200,AbilityCooldown:15};
for(const effect of row.effects)for(const [k,v] of Object.entries(effect.values))base[k]=v.base;
const meta={[row.itemName]:{base,purchaseGold:14},manta:{base:{mana_cost_max_pct:12}},bad:{base:{}}};
const S={lastState:{gold:12}};
const deps={rootPanel:root,uiCfg:{},S,ITEM_UI_MAP:meta,BOSS_RELIC_BY_ITEM:{},ownedQuote:s=>s.refund,
    BALANCE_UI:{combat:{numericScale:{goldDivisor:50,goldSubunitsPerGold:1}}},
    Entities:{IsValidEntity:()=>true,GetMaxMana:()=>10.25},
    itemPotency:s=>[s.boost??0,0],formatItemPotencyUiNum:String,
    lookupItemPotencyKeySpec:(_,k)=>["AbilityCastRange","blink_range","AbilityCooldown"].includes(k),
    evalItemPotencyValue:(value,boost)=>value*(1+boost),
    tryLocalizeAbilityToken:n=>n==="manta"?"分身":n==="bad"?"%missing%":row.tooltipDescZh,
    setNativeTooltipLabelHtml:(p,html)=>{p.html=html;}};
const source=read("src/panorama/shared/number_wire.ts").slice(read("src/panorama/shared/number_wire.ts").indexOf("export function goldText(")).replace(/^export /gm,"")
    +read("src/panorama/shared/shop_amounts.ts").replace(/^import .*$/gm,"").replace(/^export /gm,"")
    +part(native,"type TooltipRow =","function buildMutatorTooltip(")
    +part(shared,"export function itemTooltipValue(","function resolveToggleAwareItemIconUri(")
    +part(native,"function renderItemPrices(","function getCachedAbilityTooltipPanel(");
const js=ts.transpile(source,{target:ts.ScriptTarget.ES2020});
const {render,release}=new Function(...Object.keys(deps),js+`
    return {render:(ad,session)=>{const ok=renderItemTooltip(ad,session);renderItemPrices(ad,session);return ok;},
        release:releaseTooltipRows}`)(...Object.values(deps));
const initial=core.children.slice();
for(const scale of [1.5,1.25,1]){
    inner.actualuiscale_x=scale;
    const live={abilityName:row.itemName,abEntHint:333,refund:{uid:31,refund_gold:14}};
    assert.ok(render(ad,live));
    assert.deepEqual([cost.visible,outer.visible,inner.visible,badge.visible,group.visible],[true,true,false,false,true]);
    assert.ok(core.children.indexOf(group)>core.children.indexOf(outer));
    assert.equal(group.style.flowChildren,"down");
    assert.equal(group.style.width,Math.floor(480/scale)+"px");
    assert.ok(text.html.includes("<font color='#7CEBFF'>主动</font> · 闪烁震击</b></font><br>闪烁至"));
    assert.ok(text.html.includes("100%</font>")&&!text.html.includes("%%%"));
    assert.ok(core.FindChild("OtTooltipRefund").html.includes("14 金"));
    assert.ok(buyCost.visible&&price.visible&&!deficit.visible);
    assert.ok(!sale.visible&&!timer.visible);
    release();
    assert.ok(inner.visible&&timer.visible&&sale.visible&&outer.visible&&buyCost.visible&&price.visible&&deficit.visible);
    assert.deepEqual(core.children,initial);assert.equal(group.GetParent(),pool);
}
assert.ok(render(ad,{abilityName:row.itemName,abEntHint:-1,boost:0.1,isShopHover:true}));
assert.equal(outer.visible,false);
assert.ok(badge.visible&&badge.html.includes("1320 码")&&badge.html.includes("16.5 秒"));
assert.ok(text.html.includes("1320") && !text.html.includes("1200"));
assert.ok(buyCost.visible&&price.visible&&deficit.visible);
release();
S.lastState.gold=13;
assert.ok(render(ad,{abilityName:row.itemName,abEntHint:-1,isEnemyItemPreview:true}));
assert.ok(!buyCost.visible&&!deficit.visible);
release();
assert.ok(buyCost.visible&&deficit.visible);
assert.ok(render(ad,{abilityName:row.itemName,abEntHint:333,refund:{uid:31,refund_gold:8}}));
assert.ok(core.FindChild("OtTooltipRefund").html.includes("8 金"));
release();
assert.ok(render(ad,{abilityName:"manta",abEntHint:-1,ownerEnt:-1}));
assert.ok(badge.visible&&badge.html.includes("最大法力 12%"));release();
assert.ok(render(ad,{abilityName:"manta",abEntHint:333,ownerEnt:7}));
assert.ok(badge.visible&&badge.html.includes("法力 1.23"));release();
assert.ok(render(ad,{abilityName:"bad",abEntHint:-1}));
assert.equal(group.GetParent(),pool);
release();
inner.actuallayoutwidth=0;
assert.equal(render(ad,{abilityName:row.itemName,abEntHint:1}),false);
assert.ok(inner.visible&&outer.visible);
console.log("Tooltip rows passed native cost separation, Chinese Blink layout, scale, refund restore, percentage mana and incomplete-data fallback.");

// Model neutral search/filter row price reveal and recycled engine-owned search rows.
const nativeRoot=new Panel("NativeHud");
const shop=S.cachedShopRoot=new Panel("Shop",nativeRoot);
meta.item_second={purchaseGold:11};
meta.item_partial={purchaseGold:8};
const addItem=(parent,id,itemname)=>{
    const tile=new Panel(id,parent);
    new Panel("ItemImage",tile).itemname=itemname;
    return tile;
};
const box=new Panel("SearchTextEntry",shop);
const searchRoots=["SearchResults","ShopFilterResults"].map(id=>new Panel("SearchResultsContents",new Panel(id,shop)));
const costs=searchRoots.map((parent,i)=>{
    const tile=addItem(parent,"result",i?"item_second":row.itemName);
    const label=new Panel("ItemCost",tile);
    if(i) tile.flags=["NeutralItem"];
    label.style.visibility=i?"collapse":"visible";label.text=i?"11":"14";
    return label;
});
const hooks={},queue=[];
const extra={...deps,tSched:(_,fn)=>queue.push(fn),
    setText:(label,text)=>label.text=text,Game:{IsShopOpen:()=>true},
    $:{RegisterForUnhandledEvent:(name,cb)=>hooks[name]=cb}};
const shopScript=source.slice(0,source.indexOf("type TooltipRow ="))+
    read("src/panorama/tavern/native_shop_prices.ts").replace(/^import .*$/gm,"").replace(/^export /gm,"");
const openAdapter=()=>new Function(...Object.keys(extra),
    ts.transpile(shopScript,{target:ts.ScriptTarget.ES2020})+"\ninstallPriceHooks();return {syncShopPrices};"
)(...Object.values(extra));
let adapter=openAdapter();
adapter.syncShopPrices(true);
assert.deepEqual(costs.map(c=>c.text),["14","11 金"]);
assert.equal(costs[1].style.visibility,"visible");
// Recycle neutral row into a regular shop row; native cost text and visibility must reset cleanly.
costs[1].parent.flags=[];
costs[1].parent.FindChild("ItemImage").itemname="item_partial";
hooks.TextEntryChanged(box);
assert.equal(queue.length,1);queue.shift()();
assert.equal(costs[1].text,"8");
assert.equal(costs[1].style.visibility,null);
// Unknown neutral item clears stale price text and resets visibility.
costs[1].parent.flags=["NeutralItem"];
costs[1].parent.FindChild("ItemImage").itemname="unknown";
hooks.DOTAShopToggleShopFilter();
assert.equal(queue.length,1);queue.shift()();
assert.equal(costs[1].text,"");
assert.equal(costs[1].style.visibility,null);
// Restore neutral catalog item and verify reload idempotency + closed-shop no-op.
costs[1].parent.FindChild("ItemImage").itemname="item_second";
adapter.syncShopPrices(false);
assert.equal(costs[1].text,"");
adapter=openAdapter();
adapter.syncShopPrices(true);
assert.equal(costs[1].text,"11 金");
assert.equal(costs[1].style.visibility,"visible");
console.log("Native F4 neutral search/filter price reveal, row recycling and reload passed.");
