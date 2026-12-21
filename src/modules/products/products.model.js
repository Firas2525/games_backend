import mongoose from 'mongoose';

const requiredFieldSchema = new mongoose.Schema(
  {
    name: { type: String, default: 'Player_ID' },
    label: { type: String, default: 'ايدي اللاعب' },
    type: { type: String, default: 'text' },
    placeholder: { type: String, default: '' },
    required: { type: Boolean, default: true },
  },
  { _id: false }
);

const productSchema = new mongoose.Schema(
  {
    externalId: {
      type: String,
      required: true,
    },
    source: {
      type: String,
      required: true,
      enum: ['roya_usd', 'roya_syp', 'syria_card', 'sw_games', 'auto1card', 'brand1card', 'custom'],
    },
    sourceName: {
      type: String,
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    category: {
      type: String,
      required: true,
      trim: true,
    },
    mainCategory: {
      type: String,
      default: 'games',
      trim: true,
    },
    subCategoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SubCategory',
      default: null,
    },
    subCategoryName: {
      type: String,
      default: '',
      trim: true,
    },
    subCategoryImage: {
      type: String,
      default: '',
      trim: true,
    },
    isCategoryOverridden: {
      type: Boolean,
      default: false,
    },
    providerName: {
      type: String,
      default: null,
      trim: true,
    },
    providerImage: {
      type: String,
      default: null,
      trim: true,
    },
    customName: {
      type: String,
      default: null,
      trim: true,
    },
    customImage: {
      type: String,
      default: null,
      trim: true,
    },
    isNameOverridden: {
      type: Boolean,
      default: false,
    },
    isImageOverridden: {
      type: Boolean,
      default: false,
    },
    price: {
      type: Number,
      default: 0,
    },
    originalPrice: {
      type: Number,
      required: true,
      default: 0,
    },
    sellingPrice: {
      type: Number,
      default: null, // If null, uses originalPrice
    },
    discountPercent: {
      type: Number,
      default: 0,
      min: 0,
      max: 100,
    },
    currency: {
      type: String,
      default: '$',
    },
    image: {
      type: String,
      default: '',
    },
    isAvailable: {
      type: Boolean,
      default: true,
    },
    isVisible: {
      type: Boolean,
      default: true,
    },
    minCount: {
      type: Number,
      default: 1,
    },
    maxCount: {
      type: Number,
      default: null,
    },
    qtyValues: {
      type: [Number],
      default: null,
    },
    requiredFields: [requiredFieldSchema],
    isExchange: {
      type: Boolean,
      default: false,
    },
    exchangeUnitName: {
      type: String,
      default: '',
      trim: true,
    },
    unitsPerDollar: {
      type: Number,
      default: 1,
    },
    costUnitsPerDollar: {
      type: Number,
      default: null,
      select: false,
    },
    rawPayload: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (doc, ret) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        delete ret.rawPayload;
        ret.price =
          ret.sellingPrice !== null && ret.sellingPrice !== undefined && ret.sellingPrice > 0
            ? ret.sellingPrice
            : ret.price && ret.price > 0
            ? ret.price
            : ret.originalPrice || 0;
        return ret;
      },
    },
    toObject: {
      transform: (doc, ret) => {
        ret.id = ret._id;
        delete ret._id;
        delete ret.__v;
        delete ret.rawPayload;
        ret.price =
          ret.sellingPrice !== null && ret.sellingPrice !== undefined && ret.sellingPrice > 0
            ? ret.sellingPrice
            : ret.price && ret.price > 0
            ? ret.price
            : ret.originalPrice || 0;
        return ret;
      },
    },
  }
);

// Unique compound index: One product per external ID and source
productSchema.index({ source: 1, externalId: 1 }, { unique: true });
productSchema.index({ subCategoryId: 1, isAvailable: 1, isVisible: 1 });
productSchema.index({ mainCategory: 1, isAvailable: 1, isVisible: 1 });
productSchema.index({ category: 1, isAvailable: 1, isVisible: 1 });

export const Product = mongoose.model('Product', productSchema);
