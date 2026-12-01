import mongoose from 'mongoose';

const depositMethodSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      lowercase: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    iconKey: {
      type: String,
      default: 'card',
      trim: true,
    },
    iconUrl: {
      type: String,
      default: '',
    },
    imageUrl: {
      type: String,
      default: '',
      trim: true,
    },
    currency: {
      type: String,
      default: 'USD',
      trim: true,
    },
    currencyType: {
      type: String,
      enum: ['USD', 'SYP', 'OTHER'],
      default: 'USD',
    },
    currencyUnit: {
      type: String,
      default: '',
      trim: true,
    },
    ratePerUsd: {
      type: Number,
      default: 1,
      min: 0.0000001,
    },
    isCustomCurrency: {
      type: Boolean,
      default: false,
    },
    account: {
      type: String,
      default: '',
      trim: true,
    },
    address: {
      type: String,
      default: '',
      trim: true,
    },
    fee: {
      type: Number,
      default: 0,
      min: 0,
    },
    minDeposit: {
      type: Number,
      default: 1,
      min: 0,
    },
    maxDeposit: {
      type: Number,
      default: 100000,
      min: 0,
    },
    exchangeRate: {
      type: Number,
      default: 1,
    },
    instructions: {
      type: String,
      default: '',
      trim: true,
    },
    badge: {
      type: String,
      default: '',
      trim: true,
    },
    color: {
      type: String,
      default: '#F59E0B',
    },
    isEnabled: {
      type: Boolean,
      default: true,
    },
    allowReceiptImage: {
      type: Boolean,
      default: false,
    },
    requiresReceiptImage: {
      type: Boolean,
      default: false,
    },
    requiresVerification: {
      type: Boolean,
      default: false,
    },
    requiredFields: [
      {
        type: String,
        trim: true,
      },
    ],
    customFields: [
      {
        name: { type: String, trim: true },
        required: { type: Boolean, default: true },
      },
    ],
    order: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform: (doc, ret) => {
        ret.id = ret._id;
        ret.requiresReceiptImage = Boolean(ret.requiresReceiptImage);
        ret.allowReceiptImage = ret.requiresReceiptImage ? true : Boolean(ret.allowReceiptImage);
        ret.receiptImageMode = ret.requiresReceiptImage
          ? 'required'
          : (ret.allowReceiptImage ? 'optional' : 'hidden');
        delete ret._id;
        delete ret.__v;
        return ret;
      },
    },
  }
);

export const DepositMethod = mongoose.model('DepositMethod', depositMethodSchema);
