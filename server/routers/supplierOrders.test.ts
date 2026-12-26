// @vitest-environment node
import {afterEach,beforeEach,describe,it,expect,vi} from 'vitest';
import * as schema from '../../drizzle/schema';
import {MySqlDialect} from 'drizzle-orm/mysql-core';
const dialect=new MySqlDialect();
const mocks=vi.hoisted(()=>({
 order:{id:1,status:'pending',shopifyDraftOrderId:null,shopifyDraftOrderName:null} as any,
 write:vi.fn(),stripe:vi.fn(),expire:vi.fn(),createSession:vi.fn(),
 // createSupplierCheckout fixtures
 supplier:{id:2,name:'Ink House',isActive:1,merchantId:null,currency:'AUD'} as any,
 variants:[] as any[],zones:[] as any[],open:[] as any[],
 inserts:[] as {table:unknown;values:any}[],updates:[] as {table:unknown;values:any}[],
 locks:[] as {table:unknown;mode:string;skipLocked:boolean}[],reads:[] as {table:unknown;where:any}[],lockAt:0,
 transactions:0,
}));
const db={
 query:{
  supplierOrders:{findFirst:async()=>mocks.order},
  suppliers:{findFirst:async()=>mocks.supplier},
  merchants:{findFirst:async()=>({status:'active'})},
  artistSettings:{findFirst:async()=>({userId:'artist',businessCountry:'AU'})},
  users:{findFirst:async()=>({id:'artist',email:'a@example.com',name:'Ada'})},
  supplierProductVariants:{findMany:async()=>mocks.variants},
  supplierShippingZones:{findMany:async()=>mocks.zones},
 },
 // Unlocked reads list the pending candidates; each locked read takes the next one by id, and a
 // row with `locked` (held by a webhook) comes back empty under skipLocked.
 select:()=>({from:(table:unknown)=>({where:(where:any)=>{
  const listed=async()=>{mocks.reads.push({table,where});return mocks.open.map(o=>({id:o.id}));};
  return {
   then:(resolve:any,reject:any)=>listed().then(resolve,reject),
   for:async(mode:string,config?:{skipLocked?:boolean})=>{
    mocks.locks.push({table,mode,skipLocked:!!config?.skipLocked});
    if(table===schema.users)return [{id:'artist'}];
    const row=mocks.open[mocks.lockAt++];
    if(!row||(row.locked&&config?.skipLocked))return [];
    const {locked:_locked,...rest}=row;
    return [{status:'pending',...rest}];
   },
  };
 }})}),
 insert:(table:unknown)=>{mocks.write();return {values:async(values:any)=>{mocks.inserts.push({table,values});return [{insertId:table===schema.supplierOrders?77:1}];}};},
 update:(table:unknown)=>{mocks.write();return {set:(values:any)=>({where:async()=>void mocks.updates.push({table,values})})};},
};
vi.mock('../db',()=>({getDb:async()=>db}));
vi.mock('../services/core',()=>({withDatabaseTransaction:async(work:any)=>{mocks.transactions++;return work(db);}}));
vi.mock('../services/stripe',()=>({stripe:{checkout:{sessions:{retrieve:mocks.stripe,expire:mocks.expire}}},createSupplierCheckoutSession:mocks.createSession,getOrCreateStripeCustomer:vi.fn(async()=>'cus_1')}));
vi.mock('../services/exchangeRate',()=>({getExchangeRate:async()=>1,convertCents:async(c:number)=>c,currencyForCountry:(c:string)=>c==='NZ'?'NZD':'AUD'}));
vi.mock('../services/paymentEntitlements',()=>({effectivePaymentTier:async()=>'free'}));
import {supplierOrdersRouter,closeUnpaidSupplierCheckout} from './supplierOrders';
const caller=()=>supplierOrdersRouter.createCaller({user:{id:'artist',role:'artist'},req:{},res:{}} as any);
const variant=(over={})=>({id:11,title:'RL3',priceCents:4000,inventoryCount:1,stockExact:0,shopifyVariantId:'v11',product:{id:5,supplierId:2,title:'Cartridges'},...over});
const zones=[{countryCodes:'["AU"]',rates:[{name:'Express',priceCents:2500,currency:'AUD'},{name:'Standard',priceCents:1200,currency:'AUD'},{name:'Free over $100',priceCents:0,currency:'AUD',minOrderSubtotalCents:10000}]}];
const checkout=(over={})=>caller().createSupplierCheckout({supplierId:2,items:[{productId:5,variantId:11,quantity:1}],...over});
const orderUpdates=()=>mocks.updates.filter(u=>u.table===schema.supplierOrders);
beforeEach(()=>{
 vi.clearAllMocks();
 mocks.order={id:1,status:'pending',shopifyDraftOrderId:null,shopifyDraftOrderName:null};
 mocks.supplier={id:2,name:'Ink House',isActive:1,merchantId:null,currency:'AUD'};
 mocks.variants=[variant()];mocks.zones=zones;mocks.open=[];
 mocks.inserts=[];mocks.updates=[];mocks.locks=[];mocks.reads=[];mocks.lockAt=0;mocks.transactions=0;
 mocks.createSession.mockResolvedValue({sessionId:'cs_new',clientSecret:'secret_new'});
 mocks.expire.mockResolvedValue({});
 // email is on: sending an order to a supplier needs it
 vi.stubEnv('RESEND_API_KEY','fixture');vi.stubEnv('EMAIL_FROM','Tattoi <hello@tattoi.test>');
 vi.spyOn(console,'error').mockImplementation(()=>{});
});
describe('supplier order server confirmation',()=>{
 it('never marks an order paid from a client-supplied checkout ID',async()=>{expect(await caller().confirmSupplierOrder({orderId:1,stripeSessionId:'cs_unrelated_paid'})).toMatchObject({success:false,status:'pending'});expect(mocks.write).not.toHaveBeenCalled();expect(mocks.stripe).not.toHaveBeenCalled();});
 it('reports success only after the webhook has recorded payment',async()=>{mocks.order.status='paid';expect(await caller().getSupplierOrderStatus({orderId:1})).toMatchObject({success:true,status:'paid'});});
 it('rejects an order outside the ownership-scoped lookup',async()=>{mocks.order=null;await expect(caller().getSupplierOrderStatus({orderId:1})).rejects.toThrow('Order not found');});
 it('reports an abandoned checkout as not paid',async()=>{mocks.order.status='abandoned';expect(await caller().getSupplierOrderStatus({orderId:1})).toMatchObject({success:false,status:'abandoned'});});
});

describe('shipping rates for the tray',()=>{
 it('returns the zone flags and the rates that fit the subtotal, cheapest first',async()=>{
  const r=await caller().getShippingRates({supplierId:2,subtotalCents:3000});
  expect(r).toMatchObject({hasZones:true,shipsToCountry:true,artistCountry:'AU'});
  expect(r.rates).toHaveLength(3);
  expect(r.eligible.map(x=>x.name)).toEqual(['Standard','Express']);
 });
 it('says free delivery when the supplier has no zones',async()=>{
  mocks.zones=[];
  expect(await caller().getShippingRates({supplierId:2})).toMatchObject({hasZones:false,shipsToCountry:true,rates:[],eligible:[]});
 });
 it('says when the supplier does not ship to the artist',async()=>{
  mocks.zones=[{countryCodes:'["NZ"]',rates:[{name:'Standard',priceCents:900,currency:'AUD'}]}];
  expect(await caller().getShippingRates({supplierId:2})).toMatchObject({hasZones:true,shipsToCountry:false,rates:[],eligible:[]});
 });
 it('without a subtotal every reaching rate is eligible',async()=>{
  expect((await caller().getShippingRates({supplierId:2})).eligible).toHaveLength(3);
 });
});

describe('creating a supplier checkout',()=>{
 it('charges the cheapest eligible rate when none is named and returns its name',async()=>{
  const r=await checkout();
  expect(r).toMatchObject({orderId:77,shippingCents:1200,shippingRateName:'Standard',clientSecret:'secret_new'});
  expect(mocks.createSession).toHaveBeenCalledWith(expect.objectContaining({orderId:77,shippingCents:1200,shippingRateName:'Standard'}));
  expect(orderUpdates()).toEqual([{table:schema.supplierOrders,values:{stripeCheckoutSessionId:'cs_new'}}]);
 });
 it('takes the artist lock, lists recent candidates unlocked, then locks each one by id without waiting',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_old'}];
  mocks.stripe.mockResolvedValue({id:'cs_old',status:'open',payment_status:'unpaid'});
  const before=Date.now();
  await checkout();
  expect(mocks.transactions).toBe(1);
  expect(mocks.locks).toEqual([
   {table:schema.users,mode:'update',skipLocked:false},
   {table:schema.supplierOrders,mode:'update',skipLocked:true},
  ]);
  expect(mocks.reads.map(r=>r.table)).toEqual([schema.supplierOrders]);
  // Only orders from the last 25 hours: an older Stripe session cannot still be open.
  const {sql,params}=dialect.sqlToQuery(mocks.reads[0].where);
  expect(sql).toContain('`createdAt` >=');
  // The timestamp column sends the cutoff as a UTC 'YYYY-MM-DD HH:MM:SS.mmm' string.
  const cutoff=Date.parse(String(params[params.length-1]).replace(' ','T')+'Z');
  expect(before-cutoff).toBeGreaterThanOrEqual(25*60*60*1000-1000);
  expect(before-cutoff).toBeLessThanOrEqual(25*60*60*1000+1000);
 });
 it('takes no order locks when nothing is open',async()=>{
  await checkout();
  expect(mocks.locks).toEqual([{table:schema.users,mode:'update',skipLocked:false}]);
 });
 it('retires the previous open checkout with this supplier before opening a new one',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_old'}];
  mocks.stripe.mockResolvedValue({id:'cs_old',status:'open',payment_status:'unpaid'});
  await checkout();
  expect(mocks.expire).toHaveBeenCalledWith('cs_old');
  expect(orderUpdates()[0].values).toMatchObject({status:'abandoned'});
  // The new order is stored only after the old one is closed.
  const abandonAt=mocks.updates.findIndex(u=>u.values.status==='abandoned');
  expect(abandonAt).toBe(0);
  expect(mocks.createSession.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.expire.mock.invocationCallOrder[0]);
 });
 it('leaves a completed previous checkout for its webhook',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_paid'}];
  mocks.stripe.mockResolvedValue({id:'cs_paid',status:'complete',payment_status:'paid'});
  await checkout();
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(orderUpdates().some(u=>u.values.status==='abandoned')).toBe(false);
 });
 it('marks an already expired previous checkout abandoned without expiring it again',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_gone'}];
  mocks.stripe.mockResolvedValue({id:'cs_gone',status:'expired',payment_status:'unpaid'});
  await checkout();
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(orderUpdates()[0].values).toMatchObject({status:'abandoned'});
 });
 it('refuses calmly, and opens nothing, when the previous checkout cannot be expired',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_race'}];
  mocks.stripe.mockResolvedValue({id:'cs_race',status:'open',payment_status:'unpaid'});
  mocks.expire.mockRejectedValueOnce(Object.assign(new Error('Rate limited'),{type:'StripeRateLimitError'}));
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT',message:'Your last checkout with this supplier is still closing. Try again in a moment.'});
  expect(orderUpdates().some(u=>u.values.status==='abandoned')).toBe(false);
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.inserts).toEqual([]);
 });
 it('refuses calmly when Stripe cannot say whether the previous checkout is still open',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_unknown'}];
  mocks.stripe.mockRejectedValue(Object.assign(new Error('Service unavailable'),{type:'StripeAPIError'}));
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT',message:'Your last checkout with this supplier is still closing. Try again in a moment.'});
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.inserts).toEqual([]);
 });
 it('still refuses after closing the others when one of several cannot be checked',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_a'},{id:71,stripeCheckoutSessionId:'cs_b'}];
  mocks.stripe.mockImplementation(async(id:string)=>id==='cs_a'?{id,status:'open',payment_status:'unpaid'}:Promise.reject(new Error('timeout')));
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT'});
  expect(mocks.expire).toHaveBeenCalledWith('cs_a');
  expect(mocks.createSession).not.toHaveBeenCalled();
 });
 it('goes ahead once the retry finds the previous checkout paid',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_race'}];
  mocks.stripe.mockResolvedValueOnce({id:'cs_race',status:'open',payment_status:'unpaid'});
  mocks.expire.mockRejectedValueOnce(new Error('This Checkout Session is already complete'));
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT'});
  mocks.lockAt=0;
  mocks.stripe.mockResolvedValueOnce({id:'cs_race',status:'complete',payment_status:'paid'});
  expect(await checkout()).toMatchObject({orderId:77,clientSecret:'secret_new'});
  expect(orderUpdates().some(u=>u.values.status==='abandoned')).toBe(false);
 });
 it('skips a previous order a webhook holds right now, neither expiring nor marking it',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_settling',locked:true}];
  expect(await checkout()).toMatchObject({orderId:77});
  expect(mocks.stripe).not.toHaveBeenCalled();
  expect(mocks.expire).not.toHaveBeenCalled();
  expect(orderUpdates().some(u=>u.values.status==='abandoned')).toBe(false);
 });
 it('skips a previous order that was paid after the list was read',async()=>{
  mocks.open=[{id:70,stripeCheckoutSessionId:'cs_paid',status:'paid'}];
  expect(await checkout()).toMatchObject({orderId:77});
  expect(mocks.stripe).not.toHaveBeenCalled();
  expect(orderUpdates().some(u=>u.values.status==='abandoned')).toBe(false);
 });
 it('expires the new session when it cannot be stored, so nothing payable is left behind',async()=>{
  mocks.createSession.mockResolvedValue({sessionId:'cs_orphan',clientSecret:null});
  await expect(checkout()).rejects.toThrow();
  expect(mocks.expire).toHaveBeenCalledWith('cs_orphan');
 });
 it('sends typed refusals to the client instead of the masked error',async()=>{
  await expect(checkout({shippingRateName:'Free over $100'})).rejects.toMatchObject({code:'CONFLICT',message:'That delivery option no longer applies. Choose another.'});
  mocks.zones=[{countryCodes:'["NZ"]',rates:[{name:'Standard',priceCents:900,currency:'AUD'}]}];
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT',message:"Ink House doesn't ship to AU."});
  mocks.zones=zones;mocks.variants=[variant({inventoryCount:0})];
  await expect(checkout()).rejects.toMatchObject({code:'CONFLICT',message:expect.stringContaining('out of stock')});
  mocks.variants=[variant({product:{id:5,supplierId:9,title:'Cartridges'}})];
  await expect(checkout()).rejects.toMatchObject({code:'BAD_REQUEST'});
  expect(mocks.createSession).not.toHaveBeenCalled();
  expect(mocks.inserts).toEqual([]);
 });
 it('charges nothing for delivery when the supplier has no zones, even with a rate name',async()=>{
  mocks.zones=[];
  expect(await checkout({shippingRateName:'Express'})).toMatchObject({shippingCents:0,shippingRateName:null});
 });
 it('lets an availability-only item take a large quantity and caps an exact one',async()=>{
  expect(await checkout({items:[{productId:5,variantId:11,quantity:40}]})).toMatchObject({subtotalCents:160000});
  mocks.variants=[variant({inventoryCount:3,stockExact:1})];
  await expect(checkout({items:[{productId:5,variantId:11,quantity:4}]})).rejects.toMatchObject({code:'CONFLICT',message:expect.stringContaining('only 3 left')});
 });
 it('refuses a supplier that is no longer taking orders with a readable message',async()=>{
  mocks.supplier={...mocks.supplier,isActive:0};
  await expect(checkout()).rejects.toMatchObject({code:'NOT_FOUND',message:'This supplier is no longer available for new orders.'});
 });
});

describe('closing one unpaid checkout (shared with the backfill script)',()=>{
 it('marks an order that never reached Stripe abandoned without asking Stripe',async()=>{
  expect(await closeUnpaidSupplierCheckout(db,{id:5,stripeCheckoutSessionId:null})).toBe('abandoned');
  expect(mocks.stripe).not.toHaveBeenCalled();
 });
 it('expires an open session, then marks the order',async()=>{
  mocks.stripe.mockResolvedValue({status:'open',payment_status:'unpaid'});
  expect(await closeUnpaidSupplierCheckout(db,{id:5,stripeCheckoutSessionId:'cs_open'})).toBe('abandoned');
  expect(mocks.expire).toHaveBeenCalledWith('cs_open');
 });
 it('never marks a paid session, and leaves one Stripe cannot read',async()=>{
  mocks.stripe.mockResolvedValue({status:'complete',payment_status:'paid'});
  expect(await closeUnpaidSupplierCheckout(db,{id:5,stripeCheckoutSessionId:'cs_paid'})).toBe('complete');
  mocks.stripe.mockRejectedValue(new Error('No such checkout.session'));
  expect(await closeUnpaidSupplierCheckout(db,{id:5,stripeCheckoutSessionId:'cs_lost'})).toBe('unchecked');
  expect(orderUpdates()).toEqual([]);
 });
});

// lane b9-supplier-fulfilment: the artist's own order actions, through the real service under the order's row lock
describe('artist order actions',()=>{
 const listed=db.select;
 let row:any,supplierRow:any,outbox:any[];
 const as=(role:string,id='artist')=>supplierOrdersRouter.createCaller({user:{id,role},req:{},res:{}} as any);
 beforeEach(()=>{
  row={id:1,artistId:'artist',supplierId:2,status:'paid',createdAt:new Date(Date.now()-86400000),shippingAddress:'{"name":"Ada","address":{"line1":"1 A St","city":"Perth"}}',shippingName:'Ada',supplierNotifiedAt:null,fulfilmentStatus:null,shopifyDraftOrderId:null,deliveredAt:null};
  supplierRow={name:'Ink House',contactEmail:'orders@ink.test',merchantId:null};outbox=[];
  (db as any).select=()=>({from:(table:unknown)=>{const c:any={where:()=>c,limit:()=>c,
   for:(mode:string)=>{mocks.locks.push({table,mode,skipLocked:false});return c;},
   then:(ok:any,fail:any)=>Promise.resolve(table===schema.supplierOrders?(row?[{...row}]:[]):table===schema.suppliers?[supplierRow]:outbox).then(ok,fail)};return c;}});
 });
 afterEach(()=>{(db as any).select=listed;});
 const queued=()=>mocks.inserts.filter(i=>i.table===schema.notificationOutbox).map(i=>i.values);
 it('queues the supplier email for the artist\'s own paid order, under its lock, in one transaction',async()=>{
  expect(await caller().sendOrderToSupplier({orderId:1})).toEqual({queued:true});
  expect(mocks.transactions).toBe(1);
  expect(mocks.locks[0]).toEqual({table:schema.supplierOrders,mode:'update',skipLocked:false});
  expect(queued()).toEqual([{eventType:'supplier_order_email',payloadJson:'{"orderId":1}'}]);
 });
 it('queues nothing more while one is waiting, or once the supplier was emailed',async()=>{
  outbox=[{id:9}];
  expect(await caller().sendOrderToSupplier({orderId:1})).toEqual({queued:false});
  outbox=[];row.supplierNotifiedAt=new Date();
  expect(await caller().sendOrderToSupplier({orderId:1})).toEqual({queued:false});
  expect(queued()).toEqual([]);
 });
 it('treats another artist\'s order as not found',async()=>{
  row.artistId='someone-else';
  await expect(caller().sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(caller().markSupplierOrderDelivered({orderId:1})).rejects.toMatchObject({code:'NOT_FOUND'});
  row=null;
  await expect(caller().markSupplierOrderDelivered({orderId:1})).rejects.toMatchObject({code:'NOT_FOUND'});
  expect(queued()).toEqual([]);expect(orderUpdates()).toEqual([]);
 });
 it('needs a paid order',async()=>{
  for(const status of ['pending','abandoned','refunded']){
   row.status=status;
   await expect(caller().sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'CONFLICT',message:'Only a paid order can be sent to the supplier.'});
   await expect(caller().markSupplierOrderDelivered({orderId:1})).rejects.toMatchObject({code:'CONFLICT',message:'Only a paid order can be marked as arrived.'});
  }
  expect(queued()).toEqual([]);expect(orderUpdates()).toEqual([]);
 });
 it('emails a supplier with a Tattoi account too, and refuses one with no email, calmly',async()=>{
  supplierRow.merchantId=7;
  expect(await caller().sendOrderToSupplier({orderId:1})).toEqual({queued:true});
  supplierRow={name:'Ink House',contactEmail:null,merchantId:null};
  await expect(caller().sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'CONFLICT',message:expect.stringContaining('no email address')});
 });
 it('refuses an order already marked arrived, or too old to send, so the supplier never gets it twice',async()=>{
  row.fulfilmentStatus='delivered';
  await expect(caller().sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'CONFLICT',message:'You marked this order as arrived, so there is nothing to send.'});
  row.fulfilmentStatus=null;row.createdAt=new Date(Date.now()-15*86400000);
  await expect(caller().sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'CONFLICT',message:'This order is too old to send from Tattoi. Contact Ink House yourself.'});
  expect(queued()).toEqual([]);
 });
 it('marks the artist\'s own paid order arrived, and again changes nothing',async()=>{
  expect(await caller().markSupplierOrderDelivered({orderId:1})).toMatchObject({fulfilmentStatus:'delivered'});
  expect(orderUpdates()).toEqual([{table:schema.supplierOrders,values:{fulfilmentStatus:'delivered',deliveredAt:expect.any(Date)}}]);
  row.fulfilmentStatus='delivered';row.deliveredAt=new Date('2027-01-02T00:00:00Z');
  expect(await caller().markSupplierOrderDelivered({orderId:1})).toEqual({fulfilmentStatus:'delivered',deliveredAt:row.deliveredAt});
  expect(orderUpdates()).toHaveLength(1);
 });
 it('is for artists only',async()=>{
  await expect(as('client').sendOrderToSupplier({orderId:1})).rejects.toMatchObject({code:'FORBIDDEN'});
  await expect(as('client').markSupplierOrderDelivered({orderId:1})).rejects.toMatchObject({code:'FORBIDDEN'});
  expect(mocks.transactions).toBe(0);
 });
});
describe('order status with tracking',()=>{
 it('adds where the order is after the hand-off',async()=>{
  mocks.order={id:1,status:'paid',shopifyDraftOrderId:'900',shopifyDraftOrderName:'#D9',fulfilmentStatus:'shipped',trackingNumber:'AP1',trackingUrl:'https://t.test/AP1',trackingCompany:'Australia Post',shippedAt:new Date('2027-01-03T00:00:00Z'),estimatedDeliveryAt:null,deliveredAt:null,supplierNotifiedAt:null};
  expect(await caller().getSupplierOrderStatus({orderId:1})).toEqual({success:true,status:'paid',shopifyDraftOrderId:'900',shopifyDraftOrderName:'#D9',fulfilmentStatus:'shipped',supplierNotifiedAt:null,trackingNumber:'AP1',trackingUrl:'https://t.test/AP1',trackingCompany:'Australia Post',shippedAt:new Date('2027-01-03T00:00:00Z'),estimatedDeliveryAt:null,deliveredAt:null});
 });
 it('reports no tracking for an order paid before tracking existed',async()=>{
  mocks.order.status='paid';
  expect(await caller().getSupplierOrderStatus({orderId:1})).toMatchObject({fulfilmentStatus:null,trackingNumber:null,estimatedDeliveryAt:null});
 });
});
