import { defineModel } from './ci-model';
import { hashPassword } from '../php/password';

/**
 * The legacy CodeIgniter models (api/app/Models), generated from their
 * $table / $primaryKey / $allowedFields / $useTimestamps / $useSoftDeletes.
 * Their custom query methods live in the feature modules that use them.
 */
export const AppVersionModel = defineModel({
  table: 'app_version',
  allowedFields: ['android_version','android_employee_version','ios_version','ios_employee_version'],
});

export const BannerModel = defineModel({
  table: 'banner',
  allowedFields: ['name','description','web_url','image_path','type','status','latitude','longitude','option_key','option_value','radius'],
});

export const BrandModel = defineModel({
  table: 'brand',
  allowedFields: ['store_id','name','image_path','status'],
  useSoftDeletes: true,
});

export const CartModel = defineModel({
  table: 'user_cart',
  allowedFields: ['store_id','user_id','product_id','price_id','quantity','selected_date','selected_slot'],
});

export const CategoryModel = defineModel({
  table: 'category',
  allowedFields: ['name','image_path','sort_order','status'],
});

export const CategoryTagModel = defineModel({
  table: 'category_tag',
  allowedFields: ['tag_id','category_id'],
});

export const CityModel = defineModel({
  table: 'city',
  allowedFields: ['name','country_id','state_id','latitude','longitude','status'],
  useSoftDeletes: true,
});

export const CodeModel = defineModel({
  table: 'unique_code',
  allowedFields: ['ref_code'],
  useSoftDeletes: true,
});

export const CouponModel = defineModel({
  table: 'user_coupon',
  allowedFields: ['user_id','refer_id','percentage','max_limit','expire_date','order_id','status','approved_by','notes'],
});

export const CouponUsageModel = defineModel({
  table: 'new_user_coupon_usage',
  allowedFields: ['user_id','phone','coupon_code'],
  useSoftDeletes: true,
});

export const DbPaymentModel = defineModel({
  table: 'payment_db',
  allowedFields: ['dated','db_id','store_id','orders_count','orders_amount','fo_payment','app_payment','store_payment','delivery_charges','payment_status','comments','transaction_id','transaction_date'],
});

export const FcmTokenModel = defineModel({
  table: 'fcm_auth_token',
  allowedFields: ['token','expires_in'],
  useSoftDeletes: true,
});

export const FoPaymentModel = defineModel({
  table: 'payment_fo',
  allowedFields: ['dated','fo_id','order_id','order_amount','fo_payment','app_payment','store_id','store_payment','db_id','delivery_charges','actual_db_charge','status','coupon_cost','package_charge','platform_fee','final_app_amount','comments','total_app_share'],
});

export const OrderAddressModel = defineModel({
  table: 'order_address',
  allowedFields: ['order_id','address','landmark','latitude','longitude'],
});

export const OrderItemModel = defineModel({
  table: 'order_item',
  allowedFields: ['product_id','price_id','name','quantity','size','measure','price','c_gst','s_gst','total_tax','offer_price','item_total','order_id','store_id','app_share','f_share','store_amount'],
});

export const OrderLogModel = defineModel({
  table: 'order_log',
  allowedFields: ['order_id','store_id','status','status_text','updated_by','notes'],
});

export const OrderModel = defineModel({
  table: 'user_order',
  allowedFields: ['user_id','total_items','cart_total','items_cost','offer_price','item_total','total_tax','total_roundoff','address_id','payment_type','order_status','coupon_applied','coupon_percentage','coupon_amount','coupon_type','coupon_code','delivery_charge','app_amount'],
});

export const OrderPayModel = defineModel({
  table: 'order_payment',
  allowedFields: ['order_id','pay_mode','pay_partner','amount','ref_id','notes'],
});

export const OrderRatingModel = defineModel({
  table: 'order_rating',
  allowedFields: ['order_id','db_id','user_id','rating','comments','store_rating','db_rating','store_id'],
});

export const OrderStoreModel = defineModel({
  table: 'store_order',
  allowedFields: ['order_id','tax','store_id','store_price','items_price','offer_price','total_price','accepted_manager_id','assigned_boy_id','status'],
});

export const PaymentModel = defineModel({
  table: 'payment',
  allowedFields: ['dated','store_id','orders_count','orders_amount','fo_payment','app_payment','store_payment','delivery_charges','payment_status','comments','transaction_id','transaction_date'],
});

export const PaymentUtilModel = defineModel({
  table: 'payment_util',
  allowedFields: ['order_id','store_id','amount','date'],
});

export const PriceModel = defineModel({
  table: 'product_price',
  allowedFields: ['product_id','store_id','quantity','qty','measure','price','offer_price','offer','c_gst','s_gst','status','min_quantity','max_quantity','min_measure','max_measure','gsp_percentage','purchase_price','mrp'],
});

export const PriceShareModel = defineModel({
  table: 'price_share_config',
  allowedFields: ['app_amount','customer_cashback','referrer_bonus','delivery_charge','bag_charge','offer'],
});

export const ProductImageModel = defineModel({
  table: 'product_image',
  allowedFields: ['product_id','image_path'],
});

export const ProductModel = defineModel({
  table: 'product_nutrition',
  allowedFields: ['product_name','cal_grm','cal_percent','fat_grm','fat_percent','carbs_grm','carbs_percent','protein_grm','protein_percent','summary','created_by','image_path','category_id','subcategory_id','description'],
});

export const ProductRatingModel = defineModel({
  table: 'product_rating',
  allowedFields: ['order_id','store_id','user_id','product_id','price_id','rating','comments'],
});

export const ProductTagModel = defineModel({
  table: 'product_tag',
  allowedFields: ['tag_id','product_id','store_id'],
});

export const PromoCodeModel = defineModel({
  table: 'promocode',
  allowedFields: ['store_id','name','code','location','offer_percentage','max_limit','unique_user','limit_apply','limit_count','used_count','start_date','end_date','days_limit','latitude','longitude','radius','min_order_value','number_of_claims','description','type','image_path','terms'],
});

export const ReportModel = defineModel({
  table: 'transaction_log',
  allowedFields: ['ref_code','user_id','process_by_id','super_user_id','amount','provider','entry_type','page','page_option','transaction_meta','wallet_closing','comments','r_charges','d_charges','admin_charges','transaction_date'],
  useSoftDeletes: true,
});

export const SectionModel = defineModel({
  table: 'section',
  allowedFields: ['name','store_id','image_path','icon_path','sub_categories','sort_order','status'],
});

export const StoreBannerModel = defineModel({
  table: 'banner_store',
  allowedFields: ['name','store_id','description','web_url','image_path','type','status','latitude','longitude'],
});

export const StoreCategoryModel = defineModel({
  table: 'store_category',
  allowedFields: ['category_id','store_id','status'],
  useSoftDeletes: true,
});

export const StoreLikeModel = defineModel({
  table: 'store_like',
  allowedFields: ['user_id','store_id'],
});

export const StoreModel = defineModel({
  table: 'store',
  allowedFields: ['free_delivery_min','store_category_id','store_id','section_id','category_id','image_path','name','city','address','latitude','longitude','landmark','radius','delivery_charge','carry_bag','contact_name','contact_one','contact_two','status','views_count','avg_rating','wishlist_count','min_price','max_price','time_slot','is_veg','max_offer','delivery_time','fssai','gst','location_name','created_by','delivery_time','serving_status','max_offer_product_id','franchise_id','store_type'],
  useSoftDeletes: true,
});

export const StorePaymentModel = defineModel({
  table: 'payment_store',
  allowedFields: ['dated','store_id','orders_count','orders_amount','fo_payment','app_payment','store_payment','delivery_charges','payment_status','comments','transaction_id','transaction_date'],
});

export const StoreProductModel = defineModel({
  table: 'store_product',
  allowedFields: ['store_id','category_id','product_id','product_availability','stock_availability','status','avg_rating'],
});

export const StoreRatingModel = defineModel({
  table: 'store_rating',
  allowedFields: ['store_id','user_id','rating','comments'],
});

export const StoreRecentModel = defineModel({
  table: 'user_recent_view',
  allowedFields: ['store_id','user_id'],
});

export const StoreSectionCatModel = defineModel({
  table: 'section_store_id',
  allowedFields: ['store_id','store_section_id','store_category_id','status'],
});

export const StoreSectionModel = defineModel({
  table: 'store_section',
  allowedFields: ['name','image_path','sub_categories','sort_order','status'],
});

export const StoreTagModel = defineModel({
  table: 'store_tag',
  allowedFields: ['tag_id','store_id'],
});

export const SubCategoryModel = defineModel({
  table: 'sub_category',
  allowedFields: ['name','category_id','image_path','status'],
});

export const TagModel = defineModel({
  table: 'tag',
  allowedFields: ['name','image_path','type','sort_order','status'],
});

export const TimeSlotModel = defineModel({
  table: 'time_slot',
  allowedFields: ['start_time','end_time','max_orders','buffer_time','duration','delay','store_id','delivery_type','status','updated_by'],
});

export const UomModel = defineModel({
  table: 'uom',
  allowedFields: ['name'],
});

export const UserAddressModel = defineModel({
  table: 'user_address',
  allowedFields: ['user_id','flat_apartment','place_id','address','pincode','area','location','latitude','longitude','city','state','status','type','name','phone','landmark'],
});

export const UserDeletedModel = defineModel({
  table: 'user_deleted',
  allowedFields: ['phone'],
  useSoftDeletes: true,
});

export const UserModel = defineModel({
  table: 'user',
  allowedFields: ['referralcode','name','phone','password','email','role_id','image_path','super_user_id','organization_id','refer_by','referrer_code','notification_token','os_type','platform','device_meta','status','city','db_latitude','db_longitude','db_status','fo_share','radius','db_rating'],
  beforeWrite: async (row) => (row.password !== undefined && row.password !== null ? { ...row, password: await hashPassword(String(row.password)) } : row),
});

export const UserPromoCodeModel = defineModel({
  table: 'user_promocode',
  allowedFields: ['user_id','promo_id','user_phone'],
});

export const UserWalletModel = defineModel({
  table: 'user_wallet',
  allowedFields: ['available_total','user_id'],
});

export const WalletLogModel = defineModel({
  table: 'wallet_transaction',
  allowedFields: ['wallet_id','user_id','amount','reason','ref_id','type','note'],
});

export const WishlistModel = defineModel({
  table: 'store_wishlist',
  allowedFields: ['user_id','store_id'],
});
