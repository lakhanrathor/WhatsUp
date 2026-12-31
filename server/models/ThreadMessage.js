const mongoose =
require("mongoose");

const {
  ENCRYPTED_FIELDS,
  ATTACHMENT_FIELDS,
  bodyRequired,
  reactionSchema
} = require("../lib/envelope");

const threadMessageSchema =
new mongoose.Schema({

threadId:{
type:
mongoose.Schema.Types.ObjectId,
ref:"Thread",
required:true
},

senderId:{
type:
mongoose.Schema.Types.ObjectId,
ref:"User",
required:true
},

/** Plaintext body — only for unencrypted threads. See ENCRYPTED_FIELDS. */
text:{
type:String,
required: bodyRequired
},

...ENCRYPTED_FIELDS,

/* A photo or document, sealed with the same content key as the text — so only
   the thread's participants can open it (see ATTACHMENT_FIELDS). */
...ATTACHMENT_FIELDS,

/** Receipts, as on chat messages (see server/lib/receipts.js). */
status:{
type:String,
enum:["sent","delivered","read"],
default:"sent"
},
deliveredTo:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],
readBy:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],

/** When each person received / read it, for "Message info" (the sender only; never sent with messages). */
deliveredTimes:{ type:[{ user:{ type:mongoose.Schema.Types.ObjectId, ref:"User" }, at:Date, _id:false }], select:false, default:undefined },
readTimes:{ type:[{ user:{ type:mongoose.Schema.Types.ObjectId, ref:"User" }, at:Date, _id:false }], select:false, default:undefined },

/** Participants who deleted it for themselves ("Delete for me"). */
hiddenFor:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],

/** Emoji reactions, sealed for the thread's participants (see reactionSchema). */
reactions:{
type:[reactionSchema],
default:undefined
},

createdAt:{
type:Date,
default:Date.now
}

});

threadMessageSchema.index({ threadId: 1, createdAt: 1 });

module.exports =
mongoose.model(
"ThreadMessage",
threadMessageSchema
);
