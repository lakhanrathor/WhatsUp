const mongoose =
require("mongoose");

const {
  ENCRYPTED_FIELDS,
  ATTACHMENT_FIELDS,
  bodyRequired,
  envelopeSchema
} = require("../lib/envelope");

/**
 * One person's emoji reaction, sealed like a message: the server stores who
 * reacted and when, never which emoji. Envelopes go only to people who can see
 * the message itself.
 */
const reactionSchema =
new mongoose.Schema({
user:{ type:mongoose.Schema.Types.ObjectId, ref:"User", required:true },
ciphertext:{ type:String, required:true },
iv:{ type:String, required:true },
ephemeralPublicKey:{ type:String, required:true },
envelopes:{ type:[envelopeSchema], default:undefined },
cryptoVersion:{ type:Number, default:1 },
at:{ type:Date, default:Date.now }
},{ _id:false });

const messageSchema =
new mongoose.Schema({

chatId:{
type:
mongoose.Schema.Types.ObjectId,
ref:"Chat",
required:true
},

senderId:{
type:
mongoose.Schema.Types.ObjectId,
ref:"User",
required:true
},

/**
 * Plaintext body. Required only for unencrypted messages that carry no
 * attachment — end-to-end encrypted ones hold `ciphertext` instead and the
 * server never sees anything readable.
 */
text:{
type:String,
required: bodyRequired
},

/* ciphertext, iv, ephemeralPublicKey, envelopes, cryptoVersion, encrypted */
...ENCRYPTED_FIELDS,

/* attachmentUrl, attachmentIv, attachmentMimeType, attachmentFileName,
   attachmentSize, attachmentKind */
...ATTACHMENT_FIELDS,

/**
 * The message this one is a reply to. Only the reference is stored — the quoted
 * text is never copied, so a reader who has no key for the original sees a
 * placeholder rather than leaked plaintext.
 */
replyTo:{
type:
mongoose.Schema.Types.ObjectId,
ref:"Message",
default:null
},

/** Set on a copy created by forwarding, so the UI can label it. */
forwarded:{
type:Boolean,
default:false
},

status:{

    type:String,

    enum:["sent","delivered","read"],

    default:"sent"

},

/**
 * Who has received / read it. `status` only advances once everyone in the
 * message's audience (sender excluded) is listed, so group ticks mean "all".
 */
deliveredTo:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],
readBy:[{ type:mongoose.Schema.Types.ObjectId, ref:"User" }],

/**
 * Selective visibility. For encrypted messages the envelopes are what actually
 * enforce the audience; these two fields remain so the UI can label a message
 * as restricted and work out who a private thread belongs to.
 */
visibilityType:{
type:String,
default:"all"
},

visibleTo:[
{
type:
mongoose.Schema.Types.ObjectId,
ref:"User"
}
],
hiddenFor:[
{
type:
mongoose.Schema.Types.ObjectId,
ref:"User"
}
],

/**
 * A call record ("Missed voice call", "Video call · 2:31"), written by the server
 * when a call ends — never by a client, so nobody can fake one. Calls are
 * metadata the server already sees, so these aren't encrypted.
 */
callInfo:{
type:new mongoose.Schema({
media:{ type:String, enum:["audio","video"], required:true },
outcome:{ type:String, enum:["completed","missed","declined","busy","failed","unavailable"], required:true },
duration:{ type:Number, default:0 } // seconds, for completed calls
},{ _id:false }),
default:undefined
},

/** At most one per person; replaced when they pick another emoji. */
reactions:{
type:[reactionSchema],
default:undefined
},

createdAt:{
type:Date,
default:Date.now
}

});

/**
 * Every read path filters by chat and orders by time. A compound index can be
 * walked in either direction, so this serves both the ascending transcript and
 * the descending "newest page first" pagination query.
 */
messageSchema.index({ chatId: 1, createdAt: -1 });

module.exports =
mongoose.model(
"Message",
messageSchema
);
