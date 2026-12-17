import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {browser,setup,out} from './tour-browser-harness.mjs';
import {cases} from './tour-feature-cases.mjs';
const base=process.env.AUDIT_URL||'http://127.0.0.1:5240';
const fixture=cases.find(c=>c.name==='supply-total').override;
const products=fixture['suppliers.getSupplierProducts'];
const results=[];
try {
 for(const width of [320,390,820]) {
  const overrides={...fixture,
   "appointments.getArtistCalendar":[],
   'suppliers.getSuppliers':[{id:1,name:'Studio Supply',currency:'AUD'}],
   'suppliers.getSupplierProducts':[...products,{...products[0],id:2,title:'Extra long professional studio supply product name',variants:[{id:2,title:'An extra long variant label that must not stretch the shop',priceCents:4200,inventoryCount:4}]}],
   'dashboardTasks.getBusinessTasks':{tasks:[{taskType:'lead_follow_up',taskTier:'tier1',relatedEntityId:'12',title:'Follow up with Mia',context:'Botanical sleeve · awaiting a reply',priorityLevel:'high',priorityScore:90,actionType:'in_app',conversationId:12}],summary:{},counts:{}},
   'supplierOrders.getReorderRecommendations':[{supplierId:1,supplierName:'Studio Supply',orderId:7,intervalDays:30,due:true,dueAt:'2026-02-01',sampleOrders:2,items:[{quantity:2,productTitle:'Needle cartridges'}]}],
   'supplierOrders.getSupplierOrders':[{id:7,supplierId:1,status:'paid',supplier:{name:'Studio Supply'},createdAt:'2026-01-01T00:00:00Z',totalCents:6400,currency:'AUD',items:[{id:1,supplierProductId:1,variantId:1,quantity:2,productTitle:'Needle cartridges',variantTitle:'Round liner',priceCents:3200}]}],
  };
  const {page,context,errors,calls}=await setup('artist',overrides);
  await page.setViewportSize({width,height:844});
  await page.goto(base+'/conversations');
  await page.locator('#bottom-nav').getByRole('link',{name:'Today',exact:true}).click();
  await page.getByText('Follow up with Mia',{exact:true}).waitFor();
  assert.equal(await page.locator('.today-agenda-day').count(),7);
  await page.locator('.v3-home-main').getByText('$450.00',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Expand full week'}).count(),0);
  await page.screenshot({path:`${out}/today-${width}.png`});
  await page.getByRole('button',{name:'Create promo',exact:true}).click();
  await page.getByRole('dialog',{name:'Create promo',exact:true}).waitFor();
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  // Supplies in Flow: shelves, the product sheet, the tray's costs and the slide that opens checkout.
  await page.goto(base+'/supplies?supplier=1');
  await page.getByRole('heading',{name:'Studio Supply',exact:true}).waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:`${out}/supplies-${width}.png`});
  await page.getByRole('button',{name:/^Needle cartridges, /}).first().click();
  const product=page.getByRole('dialog',{name:'Needle cartridges',exact:true});
  await product.getByRole('slider',{name:'Quantity'}).focus();
  await page.keyboard.press('ArrowRight');
  await product.getByRole('button',{name:'Add 2 to your tray, A$64.00',exact:true}).click();
  await product.waitFor({state:'hidden'});
  const tray=page.locator('.tf-sup-tray');
  await tray.getByText('Platform fee, 3.4% (min A$5)',{exact:true}).waitFor();
  // A$64 + A$10 shipping + the A$5 minimum fee
  const thumb=tray.getByRole('button',{name:/^Slide to check out, A\$79\.00/});
  await thumb.focus();
  await page.keyboard.press('Enter');
  const review=page.getByRole('dialog',{name:'Order from Studio Supply',exact:true});
  await review.getByRole('button',{name:'Continue to secure checkout',exact:true}).waitFor();
  await review.getByText('Total due',{exact:true}).waitFor();
  await page.screenshot({path:`${out}/checkout-${width}.png`});
  const sent=calls.find(c=>c.name==='supplierOrders.createSupplierCheckout');
  assert.equal(sent.input.items[0].quantity,2);
  assert.deepEqual(errors,[]);
  assert(!calls.some(c=>/messages.send|promotions.create|confirmSupplierOrder/.test(c.name)));
  results.push({width,status:'passed',gridColumns:grid});
  await context.close();
 }
} finally {await browser.close();await writeFile(`${out}/today-supplies-results.json`,JSON.stringify(results,null,2));}
console.log(results);
