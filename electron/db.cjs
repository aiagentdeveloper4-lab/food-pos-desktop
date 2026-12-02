const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const path = require('node:path');

class PosDatabase {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
    this.migrate();
  }
  migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'Cashier', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS products (id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'Finished Product', purchase_price REAL NOT NULL DEFAULT 0, selling_price REAL NOT NULL DEFAULT 0, stock REAL NOT NULL DEFAULT 0, min_stock REAL NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'pcs', active INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS suppliers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', products TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT UNIQUE, loyalty_points REAL NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE IF NOT EXISTS purchases (id INTEGER PRIMARY KEY, supplier_id INTEGER, product_id INTEGER NOT NULL, quantity REAL NOT NULL, price REAL NOT NULL, invoice_no TEXT, purchased_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(supplier_id) REFERENCES suppliers(id), FOREIGN KEY(product_id) REFERENCES products(id));
      CREATE TABLE IF NOT EXISTS recipes (id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, ingredient_id INTEGER NOT NULL, quantity REAL NOT NULL, UNIQUE(product_id, ingredient_id), FOREIGN KEY(product_id) REFERENCES products(id), FOREIGN KEY(ingredient_id) REFERENCES products(id));
      CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY, invoice_no TEXT UNIQUE NOT NULL, order_type TEXT NOT NULL, customer_id INTEGER, payment_method TEXT NOT NULL, subtotal REAL NOT NULL, tax REAL NOT NULL, total REAL NOT NULL, profit REAL NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(customer_id) REFERENCES customers(id));
      CREATE TABLE IF NOT EXISTS order_items (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, product_id INTEGER NOT NULL, name TEXT NOT NULL, quantity REAL NOT NULL, price REAL NOT NULL, cost REAL NOT NULL DEFAULT 0, line_total REAL NOT NULL, FOREIGN KEY(order_id) REFERENCES orders(id), FOREIGN KEY(product_id) REFERENCES products(id));
      CREATE TABLE IF NOT EXISTS audit_log (id INTEGER PRIMARY KEY, action TEXT NOT NULL, details TEXT, user_email TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    `);
    const seed = ['Fast Food','Burgers','Pizza','Drinks','Desserts','Other Items'];
    const addCat=this.db.prepare('INSERT OR IGNORE INTO categories(name) VALUES(?)'); seed.forEach(x=>addCat.run(x));
    const count=this.db.prepare('SELECT COUNT(*) n FROM products').get().n;
    if(!count){
      const add=this.db.prepare('INSERT INTO products(name,category,type,purchase_price,selling_price,stock,min_stock,unit) VALUES(?,?,?,?,?,?,?,?)');
      [['Chicken Burger','Burgers','Finished Product',220,450,30,5,'pcs'],['Margherita Pizza','Pizza','Finished Product',420,850,18,4,'pcs'],['Cold Drink','Drinks','Finished Product',75,140,48,12,'bottle'],['Chicken','Raw Materials','Raw Material',520,0,20,5,'kg'],['Cheese','Raw Materials','Raw Material',1100,0,8,2,'kg'],['Cooking Oil','Raw Materials','Raw Material',620,0,15,4,'litre']].forEach(r=>add.run(...r));
    }
    const defaults={businessName:'Food Business POS',address:'',phone:'',taxRate:'0',currency:'PKR',stockAlertLimit:'5'};
    const put=this.db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES(?,?)'); Object.entries(defaults).forEach(([k,v])=>put.run(k,v));
  }
  all(sql,...params){return this.db.prepare(sql).all(...params)} get(sql,...params){return this.db.prepare(sql).get(...params)} run(sql,...params){return this.db.prepare(sql).run(...params)}
  settings(){return Object.fromEntries(this.all('SELECT key,value FROM settings').map(x=>[x.key,x.value]));}
  dashboard(){
    const today=this.get("SELECT COALESCE(SUM(total),0) sales, COUNT(*) orders, COALESCE(SUM(profit),0) profit FROM orders WHERE date(created_at)=date('now','localtime')");
    const month=this.get("SELECT COALESCE(SUM(total),0) sales FROM orders WHERE strftime('%Y-%m',created_at)=strftime('%Y-%m','now','localtime')");
    const low=this.all('SELECT * FROM products WHERE active=1 AND stock<=min_stock ORDER BY stock ASC');
    const best=this.all('SELECT name,SUM(quantity) qty,SUM(line_total) sales FROM order_items GROUP BY product_id,name ORDER BY qty DESC LIMIT 5');
    const trend=this.all("SELECT substr(created_at,1,10) day, SUM(total) sales, SUM(profit) profit FROM orders WHERE created_at>=datetime('now','-6 days') GROUP BY day ORDER BY day");
    return {today,monthSales:month.sales,low,best,trend};
  }
  createOrder(input,user){
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const invoice=`INV-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${String(Date.now()).slice(-6)}`;
      let customerId=null;if(input.customerPhone||input.customerName){const phone=input.customerPhone||null;const existing=phone?this.get('SELECT id FROM customers WHERE phone=?',phone):null;if(existing)customerId=existing.id;else customerId=Number(this.run('INSERT INTO customers(name,phone) VALUES(?,?)',input.customerName||'Walk-in',phone).lastInsertRowid);}
      const tax=Number(input.tax||0),subtotal=input.items.reduce((s,i)=>s+i.price*i.quantity,0);let profit=0;
      for(const item of input.items){const p=this.get('SELECT * FROM products WHERE id=?',item.id);if(!p||!p.active)throw new Error(`${item.name} is unavailable`);if(p.stock<item.quantity)throw new Error(`Insufficient stock for ${p.name}`);profit+=(item.price-p.purchase_price)*item.quantity;}
      const orderId=Number(this.run('INSERT INTO orders(invoice_no,order_type,customer_id,payment_method,subtotal,tax,total,profit,created_by) VALUES(?,?,?,?,?,?,?,?,?)',invoice,input.orderType,customerId,input.paymentMethod,subtotal,tax,subtotal+tax,profit,user?.id||null).lastInsertRowid);
      for(const item of input.items){const p=this.get('SELECT * FROM products WHERE id=?',item.id);this.run('INSERT INTO order_items(order_id,product_id,name,quantity,price,cost,line_total) VALUES(?,?,?,?,?,?,?)',orderId,p.id,p.name,item.quantity,item.price,p.purchase_price,item.quantity*item.price);this.run('UPDATE products SET stock=stock-? WHERE id=?',item.quantity,p.id);}
      this.run('INSERT INTO audit_log(action,details,user_email) VALUES(?,?,?)','CREATE_ORDER',invoice,user?.email||'local');this.db.exec('COMMIT');return {orderId,invoice,total:subtotal+tax};
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
}
module.exports={PosDatabase};
