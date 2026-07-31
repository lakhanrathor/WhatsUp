const mongoose =
require("mongoose");

const {
  ENCRYPTED_FIELDS,
  bodyRequired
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
