import assert from 'node:assert/strict';
import {browser,setup,out} from './tour-browser-harness.mjs';
import {cases} from './tour-feature-cases.mjs';
const base=process.env.AUDIT_URL||'http://127.0.0.1:5240';
const supply=cases.find(c=>c.name==='supply-total').override;
try {
 for(const width of [320,390]) {
  const {page,context,calls,errors}=await setup('artist',{...supply,'appointments.getArtistCalendar':[],
   'supplierOrders.getReorderRecommendations':[{supplierId:1,supplierName:'Studio Supply',orderId:7,intervalDays:14,dueAt:'2026-09-22T00:00:00Z',due:true,sampleOrders:3,items:[{quantity:3,productTitle:'Needle cartridges'}]}],
  });
  await page.setViewportSize({width,height:844});
  await page.goto(base+'/supplies?supplier=1');
  await page.getByText(/about every 14 days, going by 3 paid orders/).waitFor();
  await page.getByRole('button',{name:/^Needle cartridges, /}).click();
  for(let i=0;i<2;i++) await page.getByRole('button',{name:'More Quantity',exact:true}).click();
  await page.screenshot({path:`${out}/quantity-${width}.png`});
  await page.getByRole('button',{name:/^Add 3 to your tray, /}).click();
  await page.getByText('Booking fee, 3.4% (min A$5)',{exact:true}).waitFor();
  await page.getByRole('button',{name:/^Slide to check out, /}).press('Enter');
  for(let i=0;i<40 && !calls.some(c=>c.name==='supplierOrders.createSupplierCheckout');i++) await page.waitForTimeout(100);
  assert.equal(calls.find(c=>c.name==='supplierOrders.createSupplierCheckout').input.items[0].quantity,3);
  assert.deepEqual(errors,[]);await context.close();console.log('PASS quantity and cadence UI',width);
 }
 const store='https://example.com';
 const {page,context,calls,errors}=await setup('merchant',{
  'merchantAuth.getMerchantProfile':{id:7,businessName:'Studio Supply',country:'AU'},
  'catalogue.storeProofSteps':{storeUrl:store,host:'example.com',code:'tattoi-abc123',proven:false},
  'catalogue.importStore':{queued:true,alreadyQueued:false,jobId:42,storeUrl:store},
  'merchantAuth.getSyncStatus':{status:'complete',count:5,percent:100,message:'Import finished',skipped:[],
   result:{created:5,updated:0,hidden:0,needCount:2,skippedCount:0}},
 });
 await page.goto(base+'/merchant/products');
 assert.equal(await page.getByRole('button',{name:'Add product',exact:true}).count(),0);
 await page.getByRole('link',{name:'Add products',exact:true}).click();
 await page.getByLabel('Store address',{exact:true}).fill('example.com');
 await page.getByRole('button',{name:'Continue',exact:true}).click();
 await page.getByText('tattoi-abc123',{exact:true}).first().waitFor();
 const go=page.getByRole('button',{name:'Check code and import',exact:true});
 assert(await go.isDisabled(),'Nothing is copied before the supplier says it is their store');
 await page.getByRole('checkbox').check();
 await page.screenshot({path:`${out}/store-proof.png`});
 await go.click();
 await page.getByText('5 products added, hidden for now.').waitFor({state:'attached'});
 await page.screenshot({path:`${out}/store-import.png`});
 assert.deepEqual(calls.find(c=>c.name==='catalogue.importStore').input,{storeUrl:store,confirmsRights:true});
 assert(calls.some(c=>c.name==='merchantAuth.getSyncStatus' && c.input?.jobId===42));
 assert(!calls.some(c=>c.name==='merchantAuth.simulateShopifyImport'),'The old test import is not used');
 assert.deepEqual(errors,[]);await context.close();console.log('PASS store import: code shown, own store confirmed, products hidden');
} finally {await browser.close();}
